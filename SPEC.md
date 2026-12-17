# Puddle — Specification

Puddle is a self-hosted **orchestrator for CLI coding agents** (Claude Code, Codex, OpenCode, and others) — run many agents in parallel, each isolated in its own git worktree, managed from one workspace UI. On the machine hosting the work, the daemon owns worktrees and application state, while one independent `puddler` per runtime owns agent and shell processes. On your own machine, `puddle launch` gives you the frontend at `localhost`. On a remote box, **first-class SSH support** (`puddle launch user@host`) bootstraps the daemon and reaches the same frontend over a single tunnel, in the spirit of VS Code Remote-SSH: live agent terminals, file editing, diff review, git history, and port forwarding. Under systemd/launchd, independent runtimes keep running across frontend disconnects and daemon replacement. Machine reboot loses live process state; saved native conversations can resume according to host settings. An SSH host that reaps detached daemons gets a frontend-held daemon instead: closing it detaches independent host-session owners, which may survive or be reaped by host policy. Reconnection adopts survivors and reconciles ended owners (§10).

Puddle is a public, general-purpose tool. Nothing in the codebase, docs, examples, or default configuration may reference any specific company, team, or person. Use generic placeholders (`alice`, `user@devbox`, `my-repo`).

## 1. Goals and non-goals

Goals:

- Run many coding-agent sessions in parallel on one host machine — your own laptop/workstation (local mode) or a remote box (SSH mode) — each isolated in its own git worktree and branch by default (sessions can opt out of branch isolation and share — §4 "Relaxed isolation"). Both modes use the identical daemon and UI; SSH mode only adds bootstrap and a tunnel.
- Support multiple **profiles** (one per collaborator on a shared box) and, within each profile, multiple **accounts** per agent type (separate credential/config dirs), with any number of concurrent sessions per account.
- Organise work into **projects** (profile + repo + sessions + persisted UI state): a window attaches to one project, multiple windows can open the same project, and reloading a window restores the project exactly — open sessions, terminals (via log replay), and editor tabs.
- Full persistence: accounts, sessions, branches, and terminal history survive daemon restarts, SSH disconnects, and machine reboots.
- A browser UI with: session sidebar with live status, xterm.js terminals (agent + shell tabs), Monaco file viewing/editing, diff review against the base branch, git history browsing, detected-port list with forwarding, and clickable file paths / URLs in terminals.
- One-command startup: `puddle launch` locally, `puddle launch user@host` for a remote box.
- Agent-agnostic core with per-agent adapters; adding an agent means adding one adapter module.
- A **Scratchpad**: a per-profile bank of reusable prompts and free-form notes, a floating panel opened from the top bar. Each entry is either project-scoped (shown only in that project) or profile-scoped (shown everywhere in the profile); entries are drag-reorderable, filterable by tag or agent, editable inline, and insertable into the focused session in one action.
- **Saved layouts**: named snapshots of the workspace's tiling layout, saved and loaded from a top-bar Layouts popover in the Scratchpad's mould. Each is profile- or project-scoped, following the project-based-layout setting at save time; loading one whose scope disagrees with that setting flips the setting as part of the load, without erasing any stored per-project layout.

Non-goals (v1):

- User authentication/authorisation. Puddle assumes a single trusted OS user; local profiles are organisational identities. Remote registrations restrict application access to one profile but do not isolate OS-level execution or files. (This is distinct from the mandatory browser-facing token in §2 "Local security", which defends the localhost API against malicious web pages, not against local users.)
- Merge automation, PR creation, or conflict resolution.
- Replacing a full IDE. Deep editing happens via "Open in editor" deep links; Monaco covers review and quick edits.
- Multi-machine fleets. One daemon per box; `puddle launch` targets one host at a time. (Keep the CLI's host handling clean so this can grow later.)
- Native Windows hosts. v1 host platforms are Linux and macOS; Windows users are served via WSL2 (which behaves as a Linux host). The client side (browser + CLI tunnel) works from any OS.

## 2. Architecture

```
 client machine                                   host machine (local or remote)
┌──────────────────────────────┐                 ┌───────────────────────────────────┐
│ browser ── localhost:7433    │                 │  puddled  (supervised/SSH-held)   │
│               │              │  local: direct  │   ├─ REST + WS API (Hono)         │
│  puddle CLI ◄─┘              │  remote: ssh -L │   ├─ runtime controller          │
│   ├─ static web UI assets    │────────────────►│   ├─ worktree manager (git CLI)   │
│   └─ /api + /ws proxy        │    HTTP + WS    │   ├─ agent adapters (per agent)   │
└──────────────────────────────┘                 │   ├─ SQLite (source of truth)     │
                                                 │   └─ daemon-owned execution       │
                                                 └───────────────────────────────────┘
                                                               │ private runtime IPC
                                                 ┌───────────────────────────────────┐
                                                 │ puddler (one service per runtime) │
                                                 │  PTYs, provider sidecars, journals│
                                                 │  output, screens and environment  │
                                                 └───────────────────────────────────┘
```

**The CLI serves the UI; the daemon is a headless API server.** In both local mode (`puddle launch`) and SSH mode (`puddle launch user@host`) the browser talks to one stable local origin — `http://localhost:7433`, served by the `puddle` CLI — and the CLI reverse-proxies `/api` and `/ws` to the daemon: directly to `127.0.0.1:7434` locally, through the SSH tunnel remotely. One serving path for both modes, no CORS (single origin), and no host- or tunnel-port detail ever reaches the browser. The daemon is host-agnostic: it binds `127.0.0.1:7434` and neither knows nor cares where the client is. UI updates ship with the CLI — updating the CLI once updates the frontend for every host it connects to; the daemon is only forced to update when the protocol breaks (§6 Protocol versioning).

- **`puddled`** (daemon): Node 22 LTS — pinned, and shipped inside the release tarball, so the choice never depends on the host. Hono for HTTP, `node-pty` for terminals, `better-sqlite3` for state; both are native modules and ship prebuilt in the tarball. API only — no web assets. Binds `127.0.0.1:7434` by default (installs that predate the serving switch are migrated off the old 7433 default once, via a file-only `configVersion` marker in `config.json`). If that preferred port is already in use the daemon **falls back to an OS-assigned free port instead of crashing**, and records wherever it actually bound in `~/.puddle/runtime.json` so clients can still find it (§10); every start prefers `config.json`'s port, so the daemon returns to it as soon as the conflict clears. (Bun is fine as dev tooling; the daemon itself runs on the pinned Node.)
- **Web UI**: React + TypeScript, xterm.js (+ fit, web-links addons), Monaco (`@monaco-editor/react`). Built to static assets shipped inside both the standalone CLI archive and npm package (`@puddle-code/cli`).
- **UI-only development preview:** `pnpm --filter @puddle/web dev:preview` serves the real React frontend at localhost:5174 with an isolated sample profile/project and browser-memory files. Vite mode `ui-preview` omits the authenticated host gateway entirely. Its development-only entry installs fixture requests and an inert socket; unimplemented operations return an explicit preview-unavailable response. It never starts a daemon, reads host files or relaxes production authentication/protocol checks. Sample file saves last until reload; normal appearance settings remain available. Production builds exclude the preview entry and fixtures.
- **`puddler`** (runtime owner): one independent process per live agent or terminal runtime, pinned to its launch release. Its PTYs, provider sidecars and retained observations survive daemon replacement. Login terminals, notebooks and other daemon-owned execution retain their separate lifecycles.
- **`puddle` CLI** (client machine): standalone archive with a pinned Node runtime, or optional npm package; bootstraps/updates the daemon (locally or over SSH), serves the web UI and proxies `/api` + `/ws` to the daemon, opens the tunnel when remote, launches the browser, and performs the protocol handshake (§6) on every start/connect.
- **State layout on the host**, all under `~/.puddle/`:

```
~/.puddle/
├── puddle.db                 # SQLite
├── token                     # host-only authority + atomic migration version (0600)
├── browser-authority/        # frontend browser/proxy verifiers, scoped by target and origin
├── config.json               # daemon settings: PREFERRED port, log caps
├── runtime.json              # live port the daemon ACTUALLY bound + pid; written on bind, removed on clean shutdown (§10)
├── supervisor                # install.sh's selected lifetime: systemd | launchd | nohup | none (§10)
├── puddled.pid               # nohup or SSH-attached daemon pid used by bootstrap/removal lifecycle
├── profiles/<profile_id>/accounts/<agent_type>/<label>/   # per-account agent config dirs (created by puddle; named after the label at creation, suffixed -2, -3… when that name is taken; renames never move them — names are display labels)
├── profiles/<profile_id>/sessions/<agent_type>/<store-key>/   # shared conversation store: canonical adopted conversation dirs, symlinked into each account (§5)
├── profiles/<profile_id>/sessions/.merging/<agent_type>/   # a real account dir waiting to be merged into the store; empty unless a merge failed, finished by boot reconcile (§5)
├── profiles/<profile_id>/shared/<agent_type>/   # shared profile config, copied into each account while sharedAgentConfig is on (claude-code: CLAUDE.md, agents/*.md, output-styles/*.md, skills/<name>/) (§5)
├── remote/profiles/<profile_id>/       # independent remote registration, identity, grants and retirement retries
├── worktrees/<repo_id>/<session-id>/   # repo_id, not repo name — names can collide
│                      /branch-<slug>/  # shared worktrees for separate_branch = false sessions (§4)
├── logs/<session-id>/<term>.log        # append-only PTY output, one file per terminal (agent.log, shell-1.log, …)
├── logs/<session-id>/<term>.terminal.json # atomic headless-xterm screen + scrollback snapshot for attach (§6), never for login terminals
├── cockpits/<target>.json               # CLIENT side: frontend registry; legacy on-disk namespace (§10 puddle list/kill)
└── logs/frontend-<target>.log           # CLIENT side: a background frontend's own output
```

Puddle NEVER mutates or adopts agent config directories it did not create (e.g. an existing `~/.claude` or `~/.codex`). Every puddle-managed account gets a fresh directory under its profile's subtree, populated either by puddle's login flow or by **import**: `POST /api/accounts {import_dir}` COPIES a pre-existing config dir into the new puddle-owned dir, byte-for-byte and read-only — the source is never touched again, nothing is parsed beyond the agent's own state file, and the account's logged-in flag is set by asking the agent (adapter `checkLoggedIn`), never assumed (macOS keychains bind OAuth tokens to the source path, so credentials may not travel with a copy). This keeps puddle state disjoint from whatever else runs on the box.

Writers into an account's config directory follow two rules (`agents/accounts/`). New writers first check the directory with `assertPuddleOwnedConfigDir`: it must be a real directory, not a symlink, whose real path lies under the real `profiles/` directory, so a corrupted `config_dir` row or a symlinked parent cannot aim a write at `~/.claude`. JSON files such as claude-code's `settings.json` change only through `updateJsonFile`, which writes a temporary file beside the original and renames it over, reruns the change when another writer modified the file in between (three attempts), refuses to follow a symlink at the file's path, and reports a corrupt file with a fixed message that never quotes its content. New writers abort on a corrupt file. The status line and status hook installers still replace a corrupt `settings.json` with their own keys, and the owner's turn hook installer aborts. An imported claude-code `settings.json` that is a symlink (a dotfiles repository, for example) is replaced by a regular 0600 copy of its target at import, and again at startup for accounts imported earlier. The target is only read. A dangling link is removed. A link to anything other than a regular file of at most 1 MiB, or to a `.credentials.json`, is refused and left in place. A failed setup step at startup is logged and the login check still runs.

The one setting Puddle raises in every account is the agent's transcript retention (§5, "Transcript retention floor"). For claude-code that is `cleanupPeriodDays` in `settings.json`, written only after the owned-directory check and the value check in `claude-code/settings-rules.ts`.

With a profile's `sharedAgentConfig` on, Puddle also copies shared files into each account (§5, "Shared profile config"): for claude-code, `CLAUDE.md` and the files directly inside `agents/` and `output-styles/`, one directory link per shared skill at `skills/<name>`, the top-level keys of the shared settings overlay merged into `settings.json` (never `hooks`, `statusLine`, `cleanupPeriodDays` or `autoMemoryDirectory`), the shared MCP servers merged by name into the top-level `mcpServers` key of an existing `.claude.json` while no session runs on the account (every other key of that file is kept as it was), plus the account's own ledger `puddle-shared.json` and one per-launch settings file per session, `puddle-launch/<session-id>.json` (§5, "Per-repository shared memory"). The profile's shared folder also gains `memory/<key>/`, one auto memory folder per repository. Nothing else in the account is written for it, only copies the ledger records as written by Puddle are ever removed, and only links it records as created by Puddle are ever unlinked.

A migration copies the session's task list into the target account (§5, "Task carry-over"): for claude-code `tasks/<session id>/` and the legacy `todos/<id>*.json` files. Source files are never moved or deleted, and a failed launch removes only the files that copy created.

**Puddle never reads agent-account credentials — no exceptions.** Subscription rate-limit usage (the profile panel's progress bars) is fetched by asking the agent's own CLI (for claude-code: `claude -p /usage`, print mode, run with the account's config dir), so the agent authenticates itself exactly as an interactive session would and puddle touches no tokens. Results are cached per account in the daemon (each fetch spawns a process) and every failure — logged-out account, missing binary, timeout, unrecognised output — yields no data rather than wrong numbers. The usage route never waits for that process (28.56): it answers with the windows last read and their capture time, a stale reading starts one background read per account (a success is reused for five minutes, a failure kept for five minutes), and the account change event tells the browser when it ends. A login change, or a login PTY that exits with the account still logged in, drops the kept windows and discards a probe in flight, and the next probe waits for that one to exit. No timer runs the probe. Parity (when the account's status line has no fresh windows) and continue target selection still wait for a fresh reading, sharing the same one read per account, so a daemon with no client starts one only when a session reaches its limit and a continue target is chosen. The claude-code status line helper also records the account's `rate_limits.five_hour` and `rate_limits.seven_day` windows (used percentage and reset time) in the account's `puddle-status.json` when Claude's status line payload carries them, which the documentation says happens only on Pro, Max and Ultra plans after the session's first API response. Each status update rewrites the record, so an update without them leaves no windows rather than stale ones. They come from the payload Claude already passes to the status line, with no extra process and no credentials. The parity report returns them as `live_report` (28.44). The usage route does not. The desktop's client-side SSH askpass bridge (§10) is distinct: it transiently relays a response from its authentication dialogue to the local system `ssh` process, but never logs, stores, or sends that response to puddled.

**Accounts are strictly per-profile.** The API never lists, attaches, or spawns with another profile's accounts; the UI's account picker shows only the active profile's. If a collaborator wants to use "your" underlying agent subscription, they log in again under their own profile, producing an independent config dir. Note this is organisational isolation, not security — everything runs as one OS user, so anyone with shell access can read any directory; the goal is preventing accidental credential sharing and history mixing, not defending against a malicious housemate.

### Storage exhaustion

Terminal logging is best-effort: opening, flushing, rotation and closing cannot
interrupt live PTY delivery. Unsaved output retains at most 256 KiB per terminal
and 8 MiB across the daemon, discarding oldest history when full. Retries back off
from one to thirty seconds; successful partial writes are never duplicated.
Snapshot failures retain live emulators, clean temporary files and back off too.
History dropped during an outage cannot be recovered after restart.

Inactive bulk terminal logs default to three days of retention (`logRetentionDays`,
25.6; zero disables age-based cleanup). Startup and hourly sweeps atomically compact
older logs to the full configured replay tail (256 KiB by default), preserving
canonical screen/scrollback snapshots, shell histories and terminal ids. This keeps
archived restoration and hand-off fallback byte-for-byte unchanged, including older
terminals with no snapshot. Active/open logs, changed files and symlinks are skipped;
copies use bounded buffers and leave the original intact on failure. Root diagnostic
logs belong to other processes and are outside this policy. Retention follows settings
on the next sweep; an increased replay window cannot recover previously discarded
bulk output. Native conversations, worktrees and SQLite records are never swept.

SQLite capacity errors return HTTP 507 `storage_full`; failed user operations and
native conversation switches are never automatically replayed. Background runtime
status and exit observations stay in a bounded, coalesced queue (4,096 placements),
with optional `persistence_pending` on session reads until saved. PTY exit cleanup
still releases runtime ownership. Other failed metadata observations are best-effort;
SQLite remains the durable source of truth. Database recovery requires a successful
write probe and saving queued runtime observations. Full-disk boot recovery remains
separate: initialisation still requires writable authority and database storage.

The daemon asynchronously polls Puddle home, logs, worktrees, temporary storage,
registered repositories, active placement directories and account directories every
30 seconds. Available bytes below 1 GiB or available inodes below 10,000 warn; below
256 MiB or 1,000 inodes blocks new sessions/resumes and worktrees. Filesystems without
an inode limit omit that metric. Admission rechecks the actual destination paths;
an unavailable probe refuses admission rather than assuming space is available.
Checks are advisory: the write error remains authoritative for quotas and races.

Local/SSH frontends poll GET `/api/storage` (25.5) every 30 seconds while the window
has focus, the interval at which the daemon checks, and not at all while it does
not. A return to the window reads at once when 30 seconds have passed. They show a
persistent, borderless
warning until recovery, including affected paths and available space/inodes. The
endpoint requires existing browser/host authority and remains denied to remote
profile leases and the connector because it includes host-wide paths. Configuration
and host GETs never rewrite configuration. No storage cleanup deletes user work.

### Local security (mandatory, Phase 1)

Binding to `127.0.0.1` is **not** protection from the web: any website open in the user's browser can attempt `fetch("http://localhost:7433/...")`, and DNS-rebinding can defeat naive same-origin assumptions. For a daemon that can spawn agents with permissions skipped, an unauthenticated localhost API is a remote-code-execution vector via CSRF. Therefore, from Phase 1:

1. **Host authority (protocol 18.0)**: an owner-only Unix socket in a short private runtime directory admits local clients and a bundled host-side SSH helper. Ownership, permissions and stale-socket liveness are checked before use. Before reading configuration or opening authority IPC, the daemon and clients initialise the Puddle home privately: owned legacy directories with group/other read or execute permissions (such as `0755`) migrate to `0700`, without recursively changing stored data. Symlinked, foreign-owned and group/other-writable homes are rejected; existing authority files and runtime subdirectories retain strict permission checks. The host master credential stays on the host; `~/.puddle/token` atomically stores its replacement and migration version together. The protocol-18 daemon never accepts the previously distributed master on its data paths. Upgrading stops legacy connections; subsequent starts do not repeat migration.
2. **Connection leases**: the daemon retains hashes of random 256-bit connection tokens in memory. A dedicated control channel participates every 15 seconds; the lease expires after 45 seconds without participation. Tokens rotate every 30 seconds and have an absolute 60-second lifetime. Data-token possession cannot issue or renew authority. Control closure revokes immediately; monotonic deadlines bound silent partitions. Each streaming HTTP request or WebSocket has a unique client-generated resource identifier, explicitly included in control renewals. Duplicate identifiers are rejected; an attacker opening a stream with a stolen token cannot inherit legitimate renewal. Dispatch and streaming checks enforce deadlines even when timers run late. Revocation closes dependent connections without stopping daemon-owned agents.
3. **Browser authorisation**: `puddle launch` obtains a single-use, five-minute `#invite=` invitation through protected local launcher IPC (owner-only Unix socket, authenticated named pipe on Windows clients). The page clears the fragment immediately and exchanges it for an origin-scoped localStorage credential accepted only by its frontend. Private, atomically written frontend state retains only verifiers and target/origin scope, with 30-day inactivity expiry. Login survives frontend replacement and crashes; closing a tab leaves siblings authorised. Independent browser authorisations can be revoked separately. Registry records contain no credentials; internal refreshes and background logs never print invitations. `--no-browser` returns an invitation only to its requesting launcher. Old `puddle.token` storage and `#token=` fragments are removed without conversion; existing tabs ask the user to run `puddle launch` once.
4. **Browser gateway**: the frontend requires its exact `localhost:<port>` Host and browser Origin on authentication/control boundaries, rejecting foreign and null origins. It authenticates browser requests, strips supplied upstream credentials and adds its current connection authority. The main WebSocket is an authenticated bridge and reports connected only after the daemon acknowledges authentication. Browser rejection is distinct from upstream expiry, unavailability and protocol mismatch; an upstream failure never clears browser login. Vite uses the same gateway. Static frontend assets are public.
5. **Forwarded applications**: frontend content is served only on `localhost`, applications only on `127.0.0.1` at the same port. Reusable `/forward/:sid/:port` links open a trusted frontend landing page, obtain a target-scoped invitation, and exchange it on the application origin for a host-only, HttpOnly, SameSite=Strict, path-scoped cookie. Desktop terminal links and port chips obtain this application-scoped invitation in the authorised frontend before handing it to the system browser, whose storage is separate from Electron; browser frontends continue to open the reusable landing page synchronously. Only its verifier is persisted, bound to browser authorisation; every request also requires current upstream authority. Detected-port restrictions remain mandatory. Puddle credentials are stripped before forwarding; application headers, cookies, HTTP and WebSockets are preserved. Application content never executes at the frontend origin; HTML previews retain their existing sandbox.

Self-hosted mobile access uses an outbound connector and a separately served trusted browser application, with Better Auth service login and independently approved host device identities. Noise XX carries application messages through an opaque relay; host authority continues to use protocol 18.0 leases. Remote protocol 5 is independent. There is no default hosted service or provider tunnel. See [mobile design](docs/roadmap/mobile-access.md), [deployment](docs/mobile-access.md) and [acceptance](docs/acceptance/mobile-access.md).

Service login uses Google and/or GitHub OAuth only; at least one complete provider configuration is required. Better Auth owns the OAuth state, callback and cookie flows. A current provider-verified email is required at every sign-in; account registration is open to everyone through the configured providers, with no signup allowlist or registration switch. New accounts have no access to another account's hosts, and host access still requires exact browser approval. The example Caddy deployment manages HTTPS without an email contact setting. Puddle has no email/password login, email delivery or password recovery. The public authentication surface allowlists social sign-in, provider callbacks, session inspection/sign-out and optional authenticator MFA enrolment/verification/recovery codes. Passwordless MFA still gates host registration and relay admission. Different provider identities are never linked implicitly by matching email; account recovery belongs to the original provider. Startup retires legacy password credentials and all existing service sessions/challenges when such credentials are present, preserving provider bindings and host ownership. Email-only accounts require fresh service registration through local/SSH host control. Removing email login and changing the frontend pairing invitation contract bumps remote protocol to 2 and daemon/frontend protocol to 19.0; the host lease semantics are unchanged.

### Why no tmux

Each live runtime has one independent `puddler` owner for its PTYs, output and provider sidecars. The daemon owns application state and adopts those owners after replacement. tmux would duplicate that role with a second session registry that can drift. The "attach from a raw terminal" escape hatch tmux provided is replaced by `puddle attach <session>` (CLI → daemon WebSocket).

### Persistent runtimes (0.4.0)

Application protocol remains 26.1: its major already requires an approved upgrade
from released protocol-25 daemons. Frontend, daemon and runtime installations show
the corresponding component sections of the release notes in a read-only Markdown
preview. Release content ships with the software: the frontend embeds its exact
release, and authenticated `GET /api/release-notes` returns the running daemon and
selected runtime's bounded documents. No release-service request is needed to read
them. Missing older documents are omitted rather than borrowed from another build.
The remote read-only allowlist carries the same public content without granting
maintenance authority. Presentation remembers rendered component/version notes per
browser and host, merges matching releases and serialises different releases;
staged targets never count as installed software.

Managed runtime memory has one durable host ceiling, initialised to a quarter of
physical memory (or a lower reported process constraint), capped at 8 GiB. Its
private sealed ledger survives daemon replacement and retains the original
capacity. Persisted identity binds the inode, ledger instance and capacity; the
seal and ledger must reside on the same current device. Device numbers may change
across reboot, so each open pins the current device for subsequent checks rather
than comparing it with the historical seal's device number. Opening never rewrites
the seal or discards grants. Launch admission reserves essential state before dispatch. Every
process opens the ledger without a busy timeout, so a launch can meet another owner's
grant write. A busy attempt is treated as possibly committed, as an owner's own
grant changes are. The launch waits for up to five seconds instead of refusing. After
a busy attempt it observes an exact grant for its own single-use launch rather than
writing again, and it retries only while no grant exists. Every other failure,
definitive exhaustion included, still refuses at once. A launcher that closes during
that wait refuses at once, before writing anything more. Every controller start
(daemon boot, offline removal, purge and service restoration) waits the same way
for up to five seconds. Its ledger check comes before the controller claim and
writes nothing once the ledger is sealed. A first initialisation writes, but only
under the creation and controller claims with no launch recorded, when no other
process can have the ledger open. Removal reserves the controller from its first
attempt, so a second acquisition and release of its exclusion are refused during
the wait, but its guarded steps pass their controller check only once the claim
is held. It checks its exclusion again after the wait. Grant retirement
does not wait. A busy retirement leaves its fence and grant in place, and owner
discovery's backoff, the service cleanup queue, the next collection pass or the
automatic huddle recovery coordinator retires it again. A huddle recovery asked
for by hand or at startup that meets it is refused before any intent. Each owner
shares its cached grant across terminal history/screens, checkpoint work, transport
and provider bridge buffers. Idle spare returns use bounded retries. New launches
can be refused without stopping existing runtimes. Exact retirement reclaims a
grant only after its process-memory claim is free and its launch is durably fenced;
graceful execution shutdown alone cannot release that claim. These limits account
for Puddle-managed capacity, not native-agent allocations, total process RSS or a
physical filesystem quota.

Snapshot restoration opens and validates a saved file before reserving its read
workspace; a new terminal with no saved file needs no restore reservation. Already
charged parser work and snapshot waiters can yield for up to five seconds while a
grant change remains unresolved, rechecking local capacity and the same durable
grant before spending. Definitive exhaustion still refuses admission. This neither
replays terminal input nor expands the existing work queues or memory limits. An
owner's terminal snapshot, history checkpoint and native-turn reads yield the same
way, for up to five seconds, when their read workspace meets an unresolved grant
change, so another owner's ledger write no longer refuses a viewer's attach. The five
seconds are shared by all the reads queued on one controller connection, because
input, resize and stop wait behind them: a read that finds the bound spent refuses
at once, and a read that begins with nothing else queued starts a fresh bound. A
snapshot rechecks its controller after that wait, before it captures its cursor.

Concurrent canonical-screen readers share one pending serialisation only at the
same ordered input boundary. Each reader retains its own bounded metadata
admission and transfers ownership within the existing snapshot work allowance.
Queued output or geometry changes require a separate capture; repeated requests
for the same queued geometry do not add parser work. Captures retain no ANSI
cache after hand-off. Periodic persistence, fsync and shutdown flushing retain
their existing cadence and capacity checks.

Canonical headless screens reuse retained metadata for identical anonymous OSC 8
hyperlink targets within the same buffer. Repainting a link on an existing line does not allocate a new
entry; links on additional lines still require bounded marker admission. Explicit
OSC 8 identities remain separate, and xterm's marker disposal retires entries when
their last line leaves history. This prevents repeated agent redraws from exhausting
the hyperlink-entry limit and permanently disabling attach snapshots without
raising the existing link, marker or byte limits.

Runtime owners admit canonical viewport and initial parser-action capacity before
creating a native PTY, then await restore and requested geometry. A refusal prevents
the new terminal from starting with a canonical-screen gap. Preparations coalesce
per terminal, are bounded to 32 metadata entries and are cancelled by release,
forgetting or shutdown. Owners fence competing launches of the same terminal and
recheck the exact controller, socket and placement after preparation, immediately
before native dispatch. Failed dispatch releases the unused prepared screen after
queued work settles. Legacy synchronous PTY interfaces remain for their existing
callers; they are not the independent runtime launch path.

The Codex native bridge pauses unsent traffic when its shared allowance is
unavailable, preserving the native CLI and sidecar. Raw fragments, parsed metadata
and deferred forwards retain their charges through delivery; control-frame replies
own only their small copied payloads. Native messages retain their existing 100 MiB
ceiling independently of runtime IPC traversal limits. Scripted turns separately
admit retained early events and bound diagnostic/turn identifiers. Accepted writes
are never replayed, and uncertain lifecycle delivery disables full synchronisation
and scripted control rather than inventing a successful observation.

Persistent runtimes and frontend-managed host updates are required standard behaviour
from 0.4.0, without an enable/disable setting or selectable legacy backend. The
production paths described below are implemented; native provider, platform,
reboot and remaining acceptance evidence is tracked in the
[persistent-runtime acceptance script](docs/acceptance/persistent-runtimes.md).
Native Linux execution and the remaining real-provider, interactive desktop,
native installed-service, SSH/logout and actual reboot/purge checks are deferred
as manual release acceptance by the user's explicit verification decisions.
Available automated checks still apply; no native pass is inferred. Daemon composition uses
the installed independent runtime for terminals and interactive/headless agents.
Only internal fixtures can select the legacy in-process backend. Each launch probes
the host user service manager through the same inspection used by update preflight,
then pins the runtime selector before recording intent. An invalid installation
never falls back to daemon-owned PTYs. When the manager is unavailable, an owned
`nohup`/`none` installation marker permits one detached owner with an explicitly
limited host-session lifetime. Its private intent precedes dispatch, its own process
group is checked before any provider/PTY starts, and authenticated adoption proves
readiness. During launch, only an attached owner's explicit `prepared` state may
be rechecked ahead of ordinary reconciliation backoff. Storage, transport and
adoption failures retain recovery backoff; maintenance admission and the committed
binding, terminal and journal checks still gate readiness. A failed supervised
dispatch never tries another lifetime. Runtime
inspection shows the limitation; daemon-update preflight blocks limited or unknown
lifetimes while runtime-default updates leave those owners alone. Separation from
the daemon and ignoring SIGHUP do not prove logout/cgroup survival. Permanent
detached persistence is not claimed. Managerless hosts retain this labelled fallback,
and managed updates remain unsupported without a usable service manager. Native
SSH/logout/reaper acceptance remains required; a separate runtime-holding SSH
channel is an investigation, not shipped functionality or a required continuity
promise for the limited fallback. New launch records retain the kernel boot UUID
when available; detached launches require it, and an owner refuses a recorded UUID from another/unverified
boot before consuming intent. The native Windows port (in development, outside the
v1 host platforms) derives that UUID from the installation's `MachineGuid` and the
memory manager's `BootId`, replaces the process-group check of a host-session owner
with a refusal of any job that kills on close or that the ConPTY helper cannot read,
and, before retiring a dead Windows owner, ends what is still attached to the
consoles in its private `pty-roots.json` (never a GUI programme, a `Start-Process`
child or a detached process), only once its recorded pid and creation time no longer
run and only for an owner of this boot; a record the reap must keep (the helper
unavailable or silent) holds that retirement for at most ten minutes. Runtime storage records the supervision kind `windows` for owners the Windows
supervisor will parent. That supervisor (`windows-supervisor.js --home <home>`, on its proof-checked private pipe, PROTOCOL.md) starts each dispatched `windows` owner once as a detached hidden child, never restarts one, relays the runtime `shutdown` request, ends what an exited owner left on its consoles and re-adopts live owners after its own restart; nothing starts it yet. A Windows daemon chooses an owner's lifetime by asking that supervisor's pipe before any service manager: a proven supervisor that is neither contained nor stopping gives `windows` (the record is written `dispatching`, one `start-runtime` follows, then `dispatched`; removal of an inactive owner sends `stop-runtime` and is confirmed when `runtimes` lists no live owner, an absent supervisor counting as removed), no pipe gives `detached` with `host_session` lifetime, created through WMI `Win32_Process.Create` outside the daemon's jobs (a WMI refusal refuses the launch), and a foreign, silent or contained supervisor makes the lifetime unavailable. The supervisor (for `contained`) and a `host_session` owner (for its lifetime check) read the job they were started in once, at their entry, before they start any ordinary child, and later checks use that reading, since a process can read as in a job after its own first ordinary child (docs/windows.md, decision 8). That reading gives the helper 30 s to start and then 5 s to answer, a helper that does not start, does not answer or cannot show the job counts as contained, and the reading is not taken again. Because a programme's start there was seen to stall for up to 16 s, the waits on these processes allow for it: the CLI waits 95 s for a supervisor to answer, a daemon 80 s for an owner it started to come up (15 s off Windows), a daemon waits 90 s for the supervisor's answer to `start-runtime` (below the supervisor's own 120 s bound for answering a request) and the CLI waits 150 s for a Windows daemon it started or installed (docs/windows.md, decision 8). Runtime protocol compatibility covers both live IPC
and retained state, with supported majors advertised by each candidate daemon.
Host archives carry `HOST_CAPABILITIES.json`, generated through the built daemon's
passive `--host-capabilities` command. Update preflight reads bounded metadata from
the exact staged generation rather than invoking unknown candidate executables.
That metadata also records `database_schema_version`, the build's highest existing
SQLite migration number. It is application storage evidence, not another protocol
or permission to roll back. Daemon update preflight rejects missing or insufficient
candidate support, binds the observed host schema into approval, and rechecks it
after asynchronous probes. The worker checks the shutdown checkpoint's schema
again before selector changes. Runtime-default updates do not inspect daemon
storage. On startup, the daemon refuses a newer/invalid SQLite `user_version`
before changing journal mode or running application/migration writes, closing the
handle on failure. Compatible older databases still migrate forwards normally;
restoring old application data over continued runtime events is never a recovery step.
The compatibility inspector reuses the daemon's runtime bindings and authenticated
connections, checks supported majors and exact owner identity, and refuses unknown
records or an inventory changed during inspection. Runtime-only default selection
checks the current daemon's support without requiring adoption of existing owners.
This inspection does not authorise dispatch or replace impact, capacity and
quiescence checks; the coordinator composes those checks before dispatch.
The daemon also composes an interruption inventory from its existing PTY, notebook,
compilation and puddlang managers, including idle kernels and watchers. Runtime-only
default selection has no interruption impact. Controller-scoped fingerprints and
execution identities detect replacement work; they do not freeze new admissions
or authorise interruption. Final quiescence and explicit approval are separate coordinator steps.
The combined inspection uses fresh bounded storage probes and reports unsaved state,
binding its fingerprint to the exact operation/stages and runtime/impact identities.
Blocked or changing observations yield no fingerprint. Available-space measurements
remain advisory headroom, without a reservation or migration-size guarantee.
Supervision inspection corroborates the installer marker with the current daemon
PID and service identity, and includes that evidence in the fingerprint. It probes
the user manager without starting services, rejects stale/unknown supervision and
leaves manual daemons untouched during runtime-default changes.
Before read-only preflight, authorised daemon-update staging may repair a legacy
group/other-writable supervisor marker. Require an owned regular single-link file
in an owned non-shared-writable home, corroborate its kind with the exact live daemon
and service definition, then recheck the pinned inode, contents and authority before
removing only shared write bits. Failed repair leaves normal preflight blocked;
status and inspection never mutate permissions or start services. The worker
executable verifies its own PID under the recorded independent service;
systemd scopes must not contain one another. Before daemon activation, preflight
also fingerprints the existing unit and drop-ins or bounded launchd plist. The
worker rechecks configuration and outgoing service identity, issues one supervisor
stop (not a signal subject to automatic restart), then awaits its exact shutdown
checkpoint and released controller. It holds the controller claim across selector
changes, releases it before starting the unchanged service, and requires fresh
adoption proof. Daemon and combined transactions share runtime-default selection's
canonical installer. Partial changes or lost replies remain recoverable without
automatic rollback or replay. Production composition now supplies final maintenance
to private host-control daemon dispatch. Supported incomplete installations use
explicit continuation; complete installed upgrade and native failure-recovery
acceptance remain outstanding.

Application 25.11 adds explicit local/SSH completion recovery through
`puddle updates [user@host] --operation <id> --recover`. It holds the dispatch and
execution claims, fences the original worker, requires ended-worker evidence,
and uses the shared completion verifier before marking an update complete. It
rechecks the participating authority before committing. An already-complete
operation returns its recorded result. The action does not repeat installation,
stop or start commands and does not restore old application data; incomplete
selection, unavailable adoption and unknown worker lifetime leave recovery pending.
This verification-only command requires a running daemon with protocol 25.11 or newer.

Application 25.12 adds `puddle updates [user@host] --operation <id> --continue`.
With a live daemon it uses private host authority; when authority cannot connect,
the trusted OS/SSH helper invokes the verified staged daemon's pinned recovery worker.
That staged build must support 25.12. The helper passes only the exact operation
revision and returns recorded acceptance, including after a lost worker reply;
neither client path automatically resubmits an uncertain mutation. Repeating an
identical accepted helper request observes its recorded attempt. Acceptance and
worker consumption do not prove liveness or completion: inspect the operation again
to observe its verified result. Status includes bounded recovery metadata only when
requested, preserving older clients. Supporting frontends now expose live recovery
and separate local/SSH offline continuation through the same helpers.

Read-only `puddle updates [user@host] [--operation <id>]` can inspect recorded
status when daemon authority cannot connect. The existing local/SSH bootstrap
helper reads the private bounded operation ledger with shared schema and stage
receipt validation. The CLI labels this as recorded state, without opening SQLite,
starting services, issuing a lease or repeating installation. Cancellation and fresh
adoption verification still require the live control channel. Explicit continuation
uses the separate trusted helper action described above.

The worker also writes a private bounded step journal before activation. Its exact
stop/select/start plan is bound to the operation, dispatch, worker and approval;
each step records durable intent before it may issue a component command. A lost
reply or failed completion write cannot reset that step to unattempted. Subsequent
steps remain distinguishable from attempted work, but a finished entry is not fresh
service health or runtime adoption evidence. Existing journals cannot be restarted
by ordinary execution, and missing older journals grant no replay permission.

Normal updates and internal stopped-daemon recovery share shutdown observation:
verify the original service definition, supervisor shutdown, exact drained checkpoint
and released controller, then retain the controller claim without changing its epoch.
Recovery also fences dispatch/execution, checks ended-worker evidence and recorded
shutdown intent, and validates the candidate against checkpointed database/runtime
support. Authority and lifetime are rechecked after asynchronous probes. This
hand-off issues no service command and opens no application database. Public
continuation reuses this gate before dispatching its independent recovery worker.

The host updater's internal `--dispatch-recovery <revision>` mode now dispatches a
pinned independent worker for an interrupted daemon update. It uses trusted local/SSH
OS access, requires its own immutable release
and retains a bounded private attempt ledger before supervisor dispatch. Repeating
the same requested revision returns its recorded job without another dispatch. The
worker rechecks the original operation and cumulative action journals, proves
its independent service/process group, and records one execution before component
commands. Each accepted attempt fingerprints all previous step intent; a later early
failure cannot erase previously attempted work. Missing or mismatched consumed
journals block continuation. Before daemon startup, recovery retains the original
shutdown checkpoint/controller claim. Unattempted selections use the canonical
installer; attempted selections must already verify. After an attempted daemon
start, recovery requires fresh adoption and unchanged service configuration, keeping
the replacement's controller without another stop/start. Connector startup may run
when unattempted and positively stopped. After an attempted start, a fresh explicit
recovery may accept separate restart evidence only when the unchanged service has no
process, the outgoing PID has ended and private manager inspection confirms
absence. The accepted evidence binds its approved service and selected daemon generation;
execution checks it again before mutations and immediately before startup, including
after a systemd start-limit reset. An observation-only attempt cannot gain restart
permission after dispatch. Healthy replacements are observed without another start;
lost start replies require observation or a new explicit accepted attempt. The worker
rechecks operation/current adoption before
commands and requires fresh completion verification. Maintenance and later recovery
retain exclusion while any recorded worker group may still have descendants.
After confirmed daemon loss, a fresh explicit attempt may authorise another start.
Recovery requires the service to be absent/inactive, systemd failed with no main
process, or an observed idle launchd registration, and acquires the existing controller
claim without minting an epoch. An idle registration is not shutdown proof: explicit
recovery unloads it under that claim and verifies removal before bootstrap. It
reads the current committed SQLite WAL state without migrations, checking the
worker/candidate schema ceilings, checkpointed cursors, current runtime identities
and protocols, and the installed runtime default. Its private accepted restart
evidence binds those observations and is checked again by execution and immediately
before startup. Stale controller flags alone never prove absence. Owners observed
during recovery are retained in the adoption requirements alongside the original
checkpoint; completion must prove all of them through fresh authority. No database
is restored and no selection is repeated. Packaged
crash/start-limit/connector acceptance and stopped/unmanaged
installations remain incomplete; the existing public `--recover` still verifies
completion only.

Before any activation command, the updater confirms its independent service,
requires that it leads its own process group and durably records that group against
the operation, dispatch and worker identities. Commands remain in that group.
Recovery probes the group with signal zero and accepts only confirmed absence;
permission errors and reused groups cannot prove exit. Maintenance release after
worker execution requires that evidence too, in addition to the free execution
claim. A fenced job which never claimed execution cannot run component commands.
The private lifetime record is retained with the worker, without changing any
runtime contract or adding a daemon service.

Application protocol 25.9 adds bounded read-only inspection on the connector
manager's existing exclusive private socket. Fresh nonce-correlated replies expose
only the ready process identity, release/protocols and executable paths. Preflight
corroborates the exact immutable generation and public release metadata, includes
the stable manager identity in approval and compares it again after other probes.
It rechecks runtime inventory synchronously after that final asynchronous probe.
Old managers, unavailable/malformed replies, unpinned paths and offline/ambiguous
installations cannot establish absence or approval. Runtime-default updates do not
need connector inspection. Preflight now also corroborates the live PID with the user supervisor and fingerprints
the existing connector definition through the daemon's shared replacement helpers.
The private worker job carries explicit absent/running connector evidence. Before
stopping the daemon, the worker reinspects the approved connector, stops its exact
service once and waits for service removal/inactivity, process exit and socket
absence. It starts the same definition after daemon selection/start and requires a
fresh manager identity in the selected generation before final daemon adoption
verification. Worker, daemon and connector termination scopes must be separate.
Uncertain stop/start replies retain recovery state without replay. Stopped or
unmanaged connector installations still block daemon activation. Migration-aware
recovery remains a release requirement.
No profile data, remote operation or maintenance permission is added; remote and
runtime protocols remain unchanged.

Application protocol 25.7 adds bounded, correlated maintenance requests to the
existing private host-control connection. The original begin/stage/inspect/apply/
cancel/status requests require a live host-wide local/SSH lease and never renew
authority. Separately granted remote maintenance uses the bounded application 26.0
bridge described below. The daemon coordinator serialises mutations, coalesces competing
preparations and corroborates stage receipts against host files. The winning CLI
caller stages through the existing transport and embedded installer. Runtime-default
apply repeats inspection, matches exact approval evidence and rechecks authority
before consuming dispatch. The coordinator's daemon path additionally drains an
ordered pause before reinspection and passes exact outgoing controller/service
evidence into the private worker job. Rejected attempts release the pause; accepted
or uncertain dispatch retains it until shutdown or a terminal/recovery-fenced
operation with no executing worker. The launcher pause lets admitted launches finish
before pausing discovery/reconciliation. Production uses this composition after boot
reconciliation and auto-resume finish; there is no user-selectable switch. Accepted
work survives caller loss; reconnect only observes it. Supported supervised daemon
updates can now dispatch through private host control. Runtime and ordinary daemon
install/upgrade commands consume this coordinator, sharing staging, review, exact
interruption approval and bounded observation after lost apply responses. Declining
interruption leaves the staged operation available; changed authority or impact
prevents dispatch. An unavailable modern host or failed inspection cannot fall back
to the legacy installer. First installs and legacy transitions retain the embedded
bootstrap. Launchers start the selected installed daemon service before considering
an update, and approved legacy handshake updates use the shared upgrade entry.
Frontend routes and impact approval UI share the coordinator. `puddle updates`
inspects durable operation state and supports exact pre-dispatch cancellation.
Ordinary connector permission remains unchanged; the separately granted remote
maintenance bridge is described below.

Application 25.13 adds `GET/POST /frontend/updates` to local, SSH and development
frontends, using `cli/src/lib/host/updates/frontend.ts` and the existing host update
coordinator. GET reports live availability, daemon version, supported recovery and
interruption actions and bounded operation state. POST separately prepares exact
daemon/runtime releases, inspects impact, applies matching approval, cancels or
requests supported live recovery. It accepts no host selection, paths, tarballs,
receipts or arbitrary commands; the frontend supplies its own protocol. Preparation
uses the existing staging helper without activation. Replies omit stage receipts,
worker identities and private blocker target paths. Each mutation uses an existing
host-control client on a separate cancellable channel, tied to the original frontend
lease and authenticated browser request. Closing/revoking either before dispatch
closes the child lease; other windows retain their connection and accepted host
operations remain durable. Reads remain available during preparation; mutations
are serialised per frontend and coalesced by the host coordinator. Lost replies
never trigger mutation replay or offline fallback. Older compatible hosts advertise only
their supported actions. Application 25.16 adds labelled recorded status when the
daemon connection is unavailable, reusing the trusted local/SSH helper's bounded
ledger reader. The frontend retains exact browser authority checks and discards
responses after cancellation or a connection change. Settings distinguishes the
last connected daemon version and timestamped recorded operation from current
service health or adoption proof. Live mutation capabilities remain disabled while
disconnected; explicit offline continuation is described below.

Application 25.17 adds explicit **Continue recovery on host** for a recorded,
dispatched unfinished operation with a supporting staged daemon. The frontend sends
only its exact id/revision through the selected trusted local/SSH helper; the existing
browser authority and Origin boundary remains required. The helper uses the existing
private request/reply envelope over an open input channel, and the pinned dispatcher
checks that participation before recording recovery acceptance. Browser cancellation,
helper interruption, channel closure or frontend reconnection revokes pending dispatch.
Accepted recovery retains its independent worker and never creates or renews a browser
lease. Lost replies cause inspection only; identical accepted requests return recorded
acceptance without another dispatch. A staged build before 25.17 cannot use this mode
and still requires explicit CLI recovery. Recorded state remains distinct from live
service health/adoption. The reconstructed v0.3.14 first-upgrade fixture now covers
declined/approved launcher consent and automatic/manual resume. Native desktop
approval and remaining packaged platform recovery acceptance are still required.
This offline path adds no remote maintenance scope; runtime protocol remains 1.0.

Application 25.14 adds optional `include_catalogue` to private update status and
an optional catalogue in frontend status. `updates/catalogue/` reads bounded committed
runtime bindings and existing connections to group running, starting and unavailable
builds, reports the selected runtime default and running daemon version, and marks
truncated/failed inventory. It never scans native conversations, contacts every owner,
or substitutes these counts for update preflight/adoption proof. No runtime ids,
profile data, paths or process details leave this presentation boundary.

The first catalogue read starts one host-owned latest-stable release poller, using
the desktop's 30-minute cadence and a bounded shared GitHub lookup. Attempts and the
last successful result persist under `updates/release-check.json`; daemon replacement
honours the remaining cadence and network failures retain timestamped last-known
information. Persistence failures preserve in-memory discovery and do not block
connections. Shutdown aborts outstanding lookup and ignores late replies. Published
host archives embed their release repository, with a host environment override for
development; unconfigured builds perform no lookup. Only the matching host archive
plus SHA256SUMS establishes asset availability, not download/integrity completion.
Discovery never stages, changes a pin, activates or restarts anything. Frontend
preparation obtains its repository through private host status and reuses the normal
installer; the browser cannot provide a repository or tarball. Host-wide status
subscribers receive `host-updates-changed` after discovery changes and update controls;
ordinary profile-scoped viewers receive neither the event nor private catalogue access. CLI,
desktop and host share latest-release parsing and stable version comparison.
Recorded status and explicit offline continuation are available to supporting
local/SSH frontends; native platform and real-provider acceptance remain unfinished.
The catalogue addition did not change the remote or runtime protocols.

Settings → Host displays this inventory and release history, prepares selected components,
and separates impact review from explicit apply. Interruption approval names the affected
daemon-owned work and carries its exact fingerprint; stale operation revisions require
another review. Accepted operations remain observable after closing Settings, and supported
live verification/continuation actions are explicit. One shared query serves these controls
and shell offers. Host invalidations/reconnection refresh reads only; mutations neither
retry nor wait in an offline queue. Each window offers each host/component/release once,
retaining dismissal across React remounts and reconnects. Offers open Host settings and
never activate software. Compatible frontend/daemon release skew remains supported.
Daemon-update preflight rejects ordinary or huddle runtimes reporting pending state
or journal persistence before dispatch; runtime-default selection still leaves existing
owners alone. Live status with `include_recovery` can return the existing bounded
blocked `review` for an unfinished daemon takeover: `can_apply: false`, null fingerprint,
no interruption approval, and no daemon-owned interruption counts. Blockers identify
unsaved, unavailable, unsettled or changed runtimes, changed daemon release identity,
or unavailable takeover evidence. Private CLI output retains runtime targets; frontend
and remote projections retain only codes and truncation counts. Recorded/offline reads
do not manufacture live diagnostics. The panel uses the current status review rather
than an earlier action's review, and explains verification versus continuation.

The adoption writer uses the same checks for diagnostics and nonce-bound proof. A
diagnostic read writes no receipt, does not checkpoint SQLite, and never establishes
completion. A failed nonce observation returns a blocked review so supporting workers
report the underlying check instead of a missing proof file; older workers retain their
conservative behaviour. Only fixed diagnostic text may enter the operation message.
CLI recovery failures can issue one status read for details, never another mutation.
Neither recovery action repairs or restarts a degraded session. Stop/resume remains a
separate explicit interruption through existing session controls; no check or claim is
bypassed to finish an update.

Remote browsers require an explicit host-approved maintenance grant, separate
from pairing. Application 26.0/remote 5 carries the exact admitted Noise device,
host registration and grant identity on a manually participating private control
lease. The daemon independently checks private host state on admission and every
maintenance authority check; revocation invalidates that lease permanently.
Local/SSH Settings grants or revokes this permission. Existing paired devices
receive none, and remote administration cannot grant it to itself.

The connector's bounded `/api/host/updates` bridge uses private host control,
avoiding a request waiting on its own API admission pause. Ordinary profile HTTP
and WebSocket permissions remain unchanged, including direct HTTP denial of that
path. Host-owned preparation reuses the canonical installer and winning-caller
staging sequence; inspection, interruption approval, activation and online recovery
reuse the coordinator. Browser input contains no executable path, repository,
stage receipt or identity. Remote results remove private evidence, blocker paths,
free-form operation messages and repository configuration, retaining aggregate
component versions and interruption counts. Offline continuation remains local/SSH.
Dedicated child control channels close on cancellation, parent loss or revocation;
only explicit browser participation renews them. Accepted updates survive connection
loss and reconnect is observation-only. Remote windows poll status every 60 seconds
and on reconnect/open for release offers; local windows retain host invalidations.
Their feature gates compare the fixed introduction version separately from the
current application major, so resetting the minor in a later compatible major
does not hide existing controls. Unknown or incompatible hosts remain refused.
The session menu's Runtime inspector (25.15, local/SSH) shows its current build,
installed default and live agent/shell tabs. Restart requires explicit acknowledgement
that shell jobs and process state are lost and extra shells close. An opaque review
fingerprint binds the current runtime, placement, exact native ref, terminal generations
and selected immutable release. The existing control queue re-inspects before stop;
normal resume follows only confirmed clean exit, with authority and selection checked
again before launch intent. Unknown conversations, unavailable owners, unsaved history
or changed reviews refuse restart. Software installation never invokes this action.
Runtime inspection/restart remains local/SSH-only. Granted remote host-software
updates do not confer permission to restart an existing runtime.

Application 25.10 adds exact interruption consent to private local/SSH update
control. When other checks pass but daemon-owned work would stop, a supporting
client receives a separate interruption fingerprint with affected counts; ordinary
`can_apply` remains false. Apply must explicitly repeat that fingerprint as
interruption approval, matching the release and impact inspected again under the
maintenance hold. Missing consent retains the stage for confirmation, changed
evidence invalidates approval, and the worker persists matching consent before
dispatch. Clients below 25.10 retain the blocked response without extra fields;
new clients never send interruption approval to an older host. This adds no lease
authority or remote permission. Frontend impact review now repeats this exact
fingerprint only after explicit interruption approval.

Local/SSH startup of an installed independent-runtime host uses the selected pinned
host updater's trusted `--start-daemon` entry, not the installer. It holds update
coordination/execution and controller claims plus the existing installer lock while
checking selected executables, the supervisor marker and unchanged service definition.
The loaded systemd command must point to the selected daemon wrapper; launchd's plist
must match its exact label and arguments. A loaded launchd job with no PID is observed
through the existing GUI-context and documented list-column checks. Explicit startup
rechecks it and the validated plist under controller/update/installer exclusion, unloads
the exact registration once and verifies its absence. It then bootstraps the validated
plist without trusting or kickstarting the previously loaded definition. A lost unload
reply or changed evidence stops the attempt; a later explicit request can inspect the
unloaded job. Shutdown verification still requires registration removal, since an idle
job can start itself. Systemd failed services require no main process. The helper releases
the controller claim immediately before one start/bootstrap, retaining update/installer exclusion;
normal daemon startup creates the new controller and adopts surviving runtimes.
The helper changes no selector, definition or controller record. Dispatched incomplete
updates require explicit recovery; undispatched preparations do not prevent startup.
Prior completed workers must have ended. SIGINT/SIGTERM/SIGHUP stop helper commands
and release claims/installer exclusion. Installer exclusion now uses the permanent
private regular file `bin/.install-lock`, shared by the shell installer and startup
helper. Its non-blocking OS file lock survives in command descendants and releases
only when all references close, including after SIGKILL; neither owner unlinks the inode.
Linux uses `flock`, and macOS uses the system Perl's `flock` on an inherited descriptor.
Installer staging work lives under `cache/install/`; long-lived nohup launches close
the installer descriptor. Older installers' directory creation refuses this file.
An existing legacy directory lock remains ambiguous and is never removed automatically;
symlinks, hardlinks, non-private files and unexpected contents also refuse acquisition.
Removal/purge must preserve this exclusion alongside runtime references; that wider
lifecycle audit and platform acceptance remain release gates.
Native Windows hosts (in development, stage 4) keep these rules with Windows primitives
that only the pinned helper's `--start-daemon` calls so far (§10): the selectors are directory junctions changed in two
steps under the lock and repaired on every acquisition, the lock is the same permanent
`bin\.install-lock` held with an exclusive share mode (children do not inherit it, so
staging uses private random directories), the supervision marker holds `task` or
`detached`, and the stage receipt's Windows tree digest omits mode bits and flags reparse
points (PROTOCOL.md, "Private Windows installation records").
Authenticated readiness is shared by launchers, SSH attachment and stopped-host explicit
upgrades. Lost startup replies cause observation without another start or bootstrap
fallback. Different compatible release versions remain valid. Explicit startup and
accepted replacement recovery can clear a systemd `start-limit-hit` result on the exact
stopped unit once, retaining controller exclusion through the reset. They recheck the
unchanged service definition and confirm an inactive successful result before starting;
recovery also revalidates current database/runtime evidence immediately before releasing
the controller. Lost reset replies stop the attempt without starting or retrying. Other
failed results do not trigger a reset. Packaged platform acceptance remains unfinished.
This host-only executable mode adds no REST/WS, remote or runtime protocol change.

Maintenance participants also cover queued runtime controls, asynchronous native-ref
capture/resume repair, marker-file synchronisation and compilation providers. They
reuse host admission: admitted work may finish, new commands fail without queuing,
and shutdown remains irreversible after a pause release. Native observation drainage
finishes ref capture before closing shared-store adoption, preserving work triggered
by the capture callback. A daemon-owned legacy agent cannot use this observation
pause because it lacks a retained independent identity journal. Marker watchers close
and rescan current file contents on release. Compilation retains admitted builds and
coalesces observed eager changes until release; rejected manual runs are never
replayed. Programme admission drains prompt dispatch separately from its result:
accepted independent turns continue, while later runner requests await bounded,
cancellable admission. Releasing the hold sends each waiting request once; shutdown
discards unsent requests, interrupts all runners and preserves accepted independent
turns. Programme cancellation waits for admission too. Notebook admission drains
startup through request dispatch, retaining submitted cells and idle kernel state
in the interruption inventory; new execution and kernel controls fail during the
hold. Production final inspection drains clients, upkeep and log retention first;
then programmes, compilation, catalogue and marker watchers; then launches; then
native observations, runtime controls and notebook dispatch; then notification and
service cleanup; finally discovery followed by reconciliation. Owner connections
remain open throughout. Release restores those participants in reverse order and
refreshes account observations. Log retention abandons an in-flight temporary copy
before replacing its original file, and shutdown cannot reopen retention. Long admitted
compilation or programme startup can still exceed the bounded pause deadline,
causing pre-dispatch rejection and release without cancelling that work.

HTTP and WebSocket lifecycle commands share client admission. A daemon update pause
refuses new commands while allowing existing terminal output/status delivery and
version inspection. The frontend groups identical WebSocket errors into one notification.
Shutdown closes admission irreversibly, fences delayed local
PTY launches and waits for admitted handlers before closing terminal state and
SQLite. Admission drainage is distinct from the accepted update's shutdown
checkpoint, which records ownership and committed cursors before controller release.
If runtime connection drainage fails, shutdown retains SQLite and controller
ownership until process exit; a deadline does not establish that callbacks stopped.
The internal shutdown path can now accept an exact already-dispatched daemon update
reference. Signal-driven shutdown also selects that reference from an accepted
private worker record addressed to its exact PID and controller id/epoch. A later
controller cannot reuse the instruction; missing, damaged or mismatched job evidence
leaves ordinary shutdown available without an update checkpoint.
After all writers and runtime discovery drain, it flushes the SQLite WAL
and writes a private checkpoint under `updates/checkpoints/<operation>.json` before
releasing controller ownership. It records the outgoing controller, schema version,
exact runtime launch identities, pinned builds and committed event cursors, including
owners which ended during drainage. The record is bounded to 4,096 owners and 8 MiB,
contains no provider environment or credentials, and cannot overwrite an existing
checkpoint. Invalidated dispatch or failed persistence leaves shutdown incomplete
and retains the controller and database. This supplies shutdown evidence only;
replacement adoption requires separate verification. Application protocol 25.8 adds an optional
fresh nonce to exact-operation private status requests. The replacement coordinator
can publish a private adoption receipt only for an executing or recovery-required
operation with a recorded worker identity, its exact
staged generation/Node/entry point and a newer controller epoch. Every checkpointed
owner must retain its launch identity/build and committed cursor, with settled
authenticated placement binding or a confirmed final exit; interrupted or unknown
ownership cannot prove success. Failed observations do not refresh old receipts.
Publication flushes SQLite first; compatible readers ignore additive metadata
while the checkpoint digest still covers all stored fields.
The shared completion verifier under `updates/verification/` checks the exact
nonce/checkpoint/stage, live controller
and daemon port/PID records, a new private host lease and a bounded authenticated
HTTP version response. It also corroborates the replacement daemon's service and
unchanged configuration, freshly inspects the approved absent/running connector,
and rechecks selected generations, operation revision and controller after asynchronous
probes. The worker uses this same verifier after activation. Recovery-phase inspection
can produce fresh evidence without repeating installation or service mutations, but
does not itself resolve the operation or authorise another dispatch. The explicit
25.11 recovery action adds worker-lifetime exclusion and the final authorised
transition. Explicit continuation handles supported incomplete installations,
including through the trusted local/SSH helper when the daemon is stopped. Lost
replies remain observation-only. Relay maintenance uses its separate host-approved
device authority and does not expose offline continuation.

The [persistent runtimes roadmap](docs/roadmap/persistent-runtimes.md) specifies
one independent `puddler` process per live runtime and frontend-managed host
updates. The production implementation under daemon `runtime/` provides the
independent `puddler` entry point, private bounded IPC, process-lifetime ownership
claims, controller fencing, single-use launches, terminal ownership and retained
exit records. A bounded private event journal retains terminal creation/exits
through controller outages; paginated replay and acknowledgement follow the
daemon's committed observation cursor. Asynchronous persistence retries never
block PTY drainage, and overflow reports incomplete history. Agent runtime
launches own adapter resources, a bounded nonce-only hook endpoint, native
conversation claims and exact lifecycle observations independently of controller
connections. Provider-specific flags/parsers remain in the existing adapters;
their live context requires only the account's configuration directory. Runtime
protocol 1.0 is independent of the application and remote protocols; its schemas
and versioning rules live in shared `runtime/` and `RUNTIME_PROTOCOL.md`.

Implementation lives in `packages/daemon/src/runtime/`: `index.ts` and `host.ts`
compose the owner, while `ownership/`, `transport/`, `execution/`, `state/`,
`controller/` and `lifecycle/` group their supporting responsibilities. Tests use
the corresponding groups under `test/runtime/`, with shared fixtures in
`test/helpers/`. The executable entry point stays stable and consumers import
implementation modules directly.

Host release archives now also contain `puddler`, `daemon/puddler.mjs` and plain
`RUNTIME_PROTOCOL` metadata. Both host entry points share the archive's pinned Node
and native modules, the common release `VERSION`, and one bundle configuration.
`puddler --version` reports its build and private runtime protocol without starting
an owner. Release CI verifies the packaged executable with an isolated shell and
controller replacement. The embedded bootstrap accepts an explicit daemon or runtime
component, independently selecting `bin/current` or `bin/runtime-current` through
the same immutable staging path. Both selectors can share a verified tree. Runtime
bootstrap is mandatory for a fresh daemon install or a legacy daemon-only upgrade:
when the archive includes runtime support and no runtime selector exists, the
installer validates and durably publishes its first runtime default before selecting
the daemon. Existing runtime pins remain independent, including during daemon
repair. Staging and exact activation never add an unreviewed component. An interrupted
bootstrap retains any generation already referenced by either selector.
Ordinary bootstrap also reuses the staging verifier to write a private immutable
receipt for each newly extracted generation with protocol metadata. Checksum
verification, extraction and hashing use one private snapshot of the archive.
Reused trees and their receipts remain unchanged; historical archives without
protocol metadata remain unverified, and unchecked local archives retain that
explicit status. A durable receipt survives a later publication failure for
diagnostics and reference-aware collection.
Runtime
installation validates its exact version/protocol report with bounded smoke output
and time, changes no supervisor registration and starts/restarts no service.
`puddle --version` includes the selected runtime build and its private protocol.
The same bootstrap supports `--stage-only` and exact `--activate-generation` with
an expected receipt digest. Staging copies its input before checksum verification,
checks exact version/protocol output, fingerprints the tree under fixed time/byte/file
limits and fsyncs a private receipt. It changes no selectors, wrappers or services.
Activation rechecks receipt identity, tree contents and smoke output, then selects
that generation without another release lookup or download. Failed activation keeps
the diagnostic stage and previous selection. This private local record is neither
an update approval nor another connection protocol. Runtime install/upgrade now uses
the durable coordinator and surviving updater. Daemon and combined updates share
transactional recovery. Runtime removal uses coordinated daemon removal with
reviewed retention/stop choices; reference-aware maintenance keeps live builds
pinned and collects only eligible unreferenced generations. There is no standalone
runtime-uninstall command or selectable backend to disable.

The update coordinator's private operation store lives under `updates/operations/`,
with a bounded `updates/operations.json` ledger in the host home. A current operation
and 32 historical terminal operations retain exact stage receipts and separate
preflight, approval, dispatch and verification identities. Revisions fence stale
writers; matching in-progress requests observe the same operation. A single-use
dispatch and OS-held worker claim prevent concurrent execution or replay after a
crash. Uncertain application/verification keeps the operation nonterminal until
explicit verified recovery, fencing delayed starts. The record is file-and-directory
synced through the existing private JSON writer; bounded reads fail closed. Runtime
and update claims share `security/claims.ts`, preserving the existing `runtime-claims`
inodes for owners launched by older builds. The host updater
connects that store to an independent one-shot systemd/launchd job. Its immutable
release supplies the exact Node binary, worker bundle and canonical `install.sh`;
the private job record is synced before supervisor dispatch and retained after an
uncertain reply. Workers claim the accepted dispatch once, activate its exact stage,
and verify the actual selected generation and executable metadata before completion.
Installer `--select-only` requires exact activation and preserves the recorded
supervisor, unit/plist files and running services. Selector publication is directory
synced. Worker children remain in the service process group, and worker lifetime is
bounded to three minutes. Runtime owners and workers share `host/services.ts` for
literal supervisor definitions and bounded dispatch commands. Systemd working
directories use literal, specifier-escaped paths rather than command-argument
quoting; native unit-parser checks cover runtime and updater definitions.

The private host-control dispatcher composes daemon and combined updates with
final quiescence and exact compatibility/impact approval. Unverified supervision or
compatibility remains blocked. Runtime and ordinary daemon CLI updates, launcher
handshake upgrades and frontend controls share the coordinator. Explicit recovery
uses retained execution evidence without replaying uncertain actions. Mandatory
bounded maintenance retires eligible completed jobs and collects only generations
proved unused; ambiguous references and rollback pins remain retained. Native
service-retirement, reboot and remaining recovery acceptance are still required.

The runtime agent state reports sidecar roots and hidden ports, and retains
interactive fallback when installed-version checks fail. Provider version probes and
Codex sidecars use the launch environment, including its executable search path,
rather than relying on the service manager environment. Codex lifecycle cleanup
waits for app-server exit and escalates to SIGKILL after 1.5 seconds if needed.
If its bridge cannot start, Codex 0.164+ interactive fallback uses `--no-daemon`
and remains marked as degraded synchronisation. It must not attach to the shared
Codex daemon, whose idle conversation retention can outlive the PTY and block an
immediate restart. Existing shared-daemon conversations may still need their
native inactivity grace period before a replacement can acquire them. New owned bridges on Codex 0.166+ use zero idle thread-unload delay in both TUI and app-server configuration; busy native work is never forcibly unloaded.
OpenCode 2 interactive and headless launches similarly use `--standalone` to
keep their server inside the runtime lifetime, including degraded interactive
launches. OpenCode 2.2.5+ within major 2 uses a separate managed TUI plugin: the selected router state binds native identity, while durable inbox delivery, assistant-step and execution events correlate exact replies. Read watermarks and unrelated server activity never select a conversation. A managed blank/home route creates one native session before the first prompt, with navigation and cleanup fenced against late replies. The stable loader selects each owner's pinned helpers; older owners without V2 assets remain inert. Earlier V2 and unverified future majors retain fallback synchronisation. OpenCode 1 retains its existing private-server startup arguments;
Claude Code and Gemini use their foreground CLI and hook-based integrations. Claude's native background copies carry `CLAUDE_JOB_DIR` and inherit the foreground hook nonce. Unattached copies' hooks remain inert. For the verified Claude 2.1.318 supervisor protocol, a newly discovered background fork of a managed live source attaches in a separate Puddle terminal; the original remains active. Catalogue metadata only proposes attachment: the normal admitted launcher verifies the account, exact job, native conversation, working directory and worker processes. Persist one attachment intent and never retry an uncertain launch automatically. Archived, historical, foreign-account and unrelated copies are not auto-attached.

The Claude viewer binds one native job through a private bounded terminal bridge; leaving that view cannot open Claude's agent picker and silently select another job. Detachment and owner recovery preserve the worker, while explicit session stop issues one verified native stop and checks worker exit. An unavailable or unsupported supervisor never permits duplicate foreground/headless execution. The supervisor's launch conversation ID remains distinct from the current conversation after `/clear`; native hook routing and fresh CLI observations resolve the latter. Per-job private routes select each owner's pinned helpers and nonce, preserving foreground V1 dispatch compatibility. Reattachment does not submit an interruption prompt or replay input. Because a native composer may retain a draft, automated input remains unavailable until a native turn establishes a clean boundary. Runtime 1.1 advertises this launch capability; the daemon checks the exact pinned runtime before dispatching a live-job resume. Major-1 adoption and existing IPC/retained-state shapes remain compatible, and ordinary launches do not require the feature. This integration does not imply installed-profile, paid-provider or cross-version acceptance.
If a foreground-mode version probe is inconclusive, the adapter refuses launch;
both runtime and legacy composition preserve that refusal instead of invoking
an unqualified CLI fallback. Ordinary unsupported hook integrations may still
degrade without changing process ownership.
Optional Claude and Gemini capability probes may reuse one private account-local version
observation for at most 30 seconds, keyed by executable identity, arguments and
launch environment. Replacing the executable or changing the environment invalidates
it; runtime hook paths/nonces are excluded from the probe. Mandatory foreground
ownership checks never use a persisted observation. Cache failures fall back to
the bounded native version command.
Runtime IPC admits one provider turn at a time using a monotonic runtime-local
identity and exact native-ref check. It reserves bounded journal space before
dispatch, retains results across controller replacement, and records cancellation,
human takeover or runtime-exit interruption without replaying input. Runtime-owned
helper copies, stable account dispatch and separate mutable turn records preserve
managed hook/plugin code across account updates. Launches pin immutable executable,
native dependency and helper trees. Production session and programme controls use
these owners; reconciliation retains accepted results across controller replacement
without restarting programmes or replaying prompts.

Runtime owners also retain private captured-environment and shell-directory
reports through controller outages, with the existing capture gate/denylist and
bounded values/counts. Observation coalescing preserves native lifecycle and
control boundaries. Current captured values seed new PTYs; values stay out of
ordinary runtime inspection and terminal logs/screens. These records and explicit
capture/purge controls are routed for adopted owners. Reconciliation commits
observations to the application database and converges the profile capture policy.

Frontend terminal fits send no resize before attachment; pending geometry is
coalesced until the replay arrives, including after reconnect. Resizing ended or
historical views changes only the browser grid, with no live runtime mutation.
Restored focus and mouse modes can emit reports when browsing these transcripts;
exact focus, click, drag and wheel reports are ignored after confirmed exit or
on historical views. Live reports still reach the application. Typed input,
reports mixed with input and uncertain delivery remain errors.

The runtime owner tags output/snapshots with a native-lifecycle segment id,
writes separate raw logs per segment and terminal generation, and saves immutable
boundary/exit checkpoints while keeping live emulators intact. Bounded asynchronous
checkpoint writes report a history gap on failure; historical reads validate their
identity and never substitute a different segment. Native switches clear the
owner's acknowledged placement; mutations require an explicit segment/placement
address and remain fenced until the daemon commits and binds the new placement.
Snapshot reads preserve the owner's grid rather than resizing it. Bounded raw-log
compaction requires exact retired-writer evidence and preserves replay tails;
unread or unresolved programme results remain protected by retained-result
accounting. Owner-local buffer limits share the sealed host memory allowance,
including persistence scratch/work capacity. These bounds do not claim a physical
filesystem quota or a limit on arbitrary native-provider memory.

Migration 029 adds `runtime_bindings` for immutable launch identity, active
placement/conversation, build metadata and transactional observation cursors.
Migration 030 adds immutable segment-to-placement history and the active segment
pointer. Launch intent includes the initial segment; each switch commits its
boundary, placement, cursor and application effects together. Older experimental
rows without segment evidence cannot acquire an invented binding. Runtime owners
never open this database; their binding acknowledgement follows its commit.
The daemon now acquires the runtime controller claim and inspects known external
owners with bounded concurrency before its legacy boot-reconciliation pass.
Prepared/running runtime bindings protect their active placements from blanket
interruption and auto-resume, including when owner authentication or connection
fails. Shutdown closes these control streams without stopping their owners and
releases the controller only after application writers and servers stop.
Migration 031 stores private terminal/capture observations and bounded turn
results. Boot and live journal reconciliation commit native switches, immutable
segment mappings, environment changes, terminal inventory, results and the event
cursor in one transaction per page. The daemon then binds the committed placement
and acknowledges retained events. Results never enter public audit events; full
private retention or an incomplete journal leaves reconciliation pending without
replaying execution. Owner state is checked against committed observations before
binding. Disconnected owners reconnect with bounded backoff; no uncertain
command is retried. After acquiring the exclusive owner claim, the daemon fences
any delayed start, imports all final journal pages and commits the ended binding
atomically. Complete final exit records remain exited/failed; confirmed owner loss
becomes interrupted and unresolved accepted turns retain an interrupted outcome.
A journal gap or failed database commit preserves unresolved ownership. Confirmed terminal boot losses follow the
configured auto-resume policy; natural
exits do not resume. Agent owner loss remains explicitly resumable until supervisor
cleanup can prove provider sidecars and descendants have ended.
Migration 040 records explicit read/discard dispositions for retained terminal
programme outcomes. Application 26.1 exposes bounded metadata inspection and
exact fingerprint-bound actions to local/SSH users and their CLI/MCP clients.
The run must have finished; profile, operation, runtime and turn ownership remain
checked. Audit and consumption commit atomically without replaying execution.
Only explicit reads return retained reply text. Both choices allow ordinary
capacity reclamation, even if a read response is lost; repeated requests observe
the same disposition and return text only while retained. No audit asserts
delivery, and running/unknown outcomes never expire automatically.
Migration 039 queues ended runtime registrations atomically with their final
binding state and seeds previously ended owners. An indexed pending queue supplies
at most 32 owners per pass, with four removals in flight; unavailable owners cannot
starve later pages. Cleanup acquires launch, dispatch and owner claims, verifies
the exact host/runtime service target and fences delayed starts before removal.
Both already-absent registrations and successful unregister commands require bounded,
positive absence inspection through a reachable manager. Systemd must report the exact
unit missing, inactive and dead with no main PID or pending reload; launchd must report
the exact job absent in an available domain. Historical `removed` records are reinspected
when cleanup is invoked again, and a reappeared registration is removed under the same
claims. Other failures remain pending. A completed database receipt prevents repeated
background collection after daemon replacement; it is not current service or release
collection evidence. Shutdown drains pending
commands before closing the database and releasing controller authority.
Registration cleanup preserves journals, checkpoints, results and pinned assets;
it is not proof that unmanaged provider descendants have ended. Reference-aware
collection requires separate retirement evidence, including the verified reboot
barrier for unresolved descendants. Actual provider-descendant and reboot
acceptance remains open.

The internal host removal runtime phase now lives in `host/removal/`. Its offline
controller acquires update, controller and installation exclusion before opening the
existing application database, requires the current schema without migration, and
reuses runtime discovery, reconciliation and serial controls. Unknown on-disk owners
and unfinished updates prevent a complete review. The bounded review lists exact
runtime/placement identities, live terminals and pinned releases. Explicit retention
leaves processes and files intact; explicit stop rechecks impact inside each control
queue and uses durable stop intent. A recorded uncertain stop is never resent by this
path. Changed native refs, terminal generations, owners or releases require fresh
review; output acknowledgements and resize do not. All admitted inspection/control
work drains before releasing ownership. An outer removal guard can retain update and
installation exclusion across service shutdown, the offline runtime phase and final
file handling. Child commands inherit the installation descriptor; releasing the guard
while it still owns the controller is refused. The configured home spelling is preserved
for installed executable arguments, with canonical location checks for guard reuse.
Internal service teardown reviews owned bounded definitions and exact supervisor/process
identity, reuses the update shutdown checks, and observes a lost stop reply without
repeating it. Definitions remain available until shutdown is confirmed. Unregistration
requires controller ownership, unchanged definitions and stopped-process evidence;
systemd disable/reset/reload and final manager-backed absence must be confirmed.
The internal service phase now records a bounded private journal under
`installation/removal/services.json`, pinning the selected release, reviewed services
and original definition bytes. It shares the updater's durable serial action writer:
intent is persisted before dispatch, completion after observation, and a started action
cannot be dispatched again by reopening the journal. Explicit observation can complete
a consumed stop or unregistration only from fresh service/process/definition evidence.
New plans record systemd disablement, failed-state reset, definition deletion and
manager reload independently; launchd deletion follows its recorded unload. Explicit
continuation verifies consumed steps and dispatches only still-planned steps. Deletion
checks the bounded original bytes, ownership and inode immediately before unlinking
and syncs the service directory. After deletion, systemd may need a reload while the
unit is still known but inactive; this is admitted only at that boundary, and final
completion still requires fresh manager-backed absence. Older coarse plans remain
readable and observation-only after their unregistration intent has been consumed.
Missing or malformed journals are never recreated by continuation. Original definitions
may contain environment values and remain private host data. These records support
future removal/reinstallation orchestration; they do not themselves disable remote
registrations, decide runtime disposition or restore an installation.
An active removal record fences direct daemon startup before authority/database access,
selected-service startup, update ledger mutations and the embedded installer. Passive
update inspection remains available. Missing selectors cannot turn a removal-only host
into a legacy bootstrap candidate. Malformed or linked active records remain blocking;
unavailable inspection is never permission to start or overwrite the installation.
An unattempted service plan can be cancelled under removal exclusion: every action must
still be planned, then a same-directory rename retains one private cancelled review and
clears the active fence. Old operation objects cannot cancel a later plan. Once any
intent has been recorded, explicit recovery is required; complete service unregistration
also retains the fence until explicit configuration restoration completes. This does not terminate
the already-running daemon or independently hosted runtimes during review/cancellation.
The internal restoration phase under `host/removal/restoration/` requires completed
service removal, the same selected release and retained controller/update/installer
exclusion. It publishes the original definition bytes into their exact user service
paths without overwriting an existing file or link. Publication and subsequent recovery
observation sync both file and directory. Systemd reload and enable steps share the durable
action writer; consumed commands are observed, never replayed. Explicit continuation
requires the existing exact restoration journal, never a newly created substitute after
missing evidence. Enabling omits `--now`; the service stays stopped. Changed definitions,
unknown shutdown, revoked authority or
unconfirmed enablement keep the removal fence. After fresh configuration/stopped-service
checks, a same-directory hand-off retains the completed removal record and clears that
fence for ordinary selected startup. Restoration history is bounded to the current and
previous action records plus the latest restored review. This phase never starts a
runtime, changes a selector, restores application data or re-enables remote registrations.
`puddle install daemon` now checks passive selected-release capabilities before its
already-installed shortcut. Supporting application 25.18 helpers expose only bounded
recorded state and an exact removal id over trusted OS/SSH execution. An incomplete
removal refuses installation; completed removal can restore its saved configuration,
and an existing restoration journal requires explicit continuation. The helper pins its
own Node/entry/selected release and retains update/controller/installer exclusion.
After an uncertain reply the CLI observes the exact hand-off without repeating dispatch,
then reuses authenticated readiness or ordinary selected-service startup. Repeated install
does not restart an already-connected daemon. A different explicitly requested release
follows the existing update coordinator after restoration. No private definitions leave
the host, no remote grants are added and no runtime restart is dispatched by restoration.
End-to-end retained-runtime adoption and actual Linux restoration acceptance remain
required before this is a complete reinstallation flow.
Application 25.19 wires `puddle remove daemon` to this coordinator for local and SSH
targets. It asks before disabling remote access and stopping daemon-owned work, then
reviews independent runtimes under exclusive offline ownership. The default retains
runtimes; an interactive choice or `--stop-runtimes` explicitly stops the exact reviewed
owners and shell generations. The CLI also names independent huddles in this review:
retention leaves their triggers/scripts running, and live terminal counts do not
represent that work. Stop consent covers huddle work alongside agent/shell jobs.
`--yes` alone retains them. Finish rechecks the review,
uses existing durable runtime stop intent, verifies unregistration and drains the
controller before recording an exact attempt receipt. A lost reply is inspected,
never resent; a later explicit removal continues the recorded service id. Changed or
unavailable evidence remains unresolved. Remote disablement precedes either service
stop and is verified again before completion; profile enablement and new connector
startup are fenced meanwhile. Registration credentials and grants are retained but
disabled, including after deliberate reinstallation.
If disablement stops partway through the profiles, a later explicit removal continues
through the selected connector helper with the exact removal id. It requires the same
selected release and started disable action, and rechecks that record across async
boundaries. Existing profile writer locks serialise inspection and disablement. Already
disabled registrations are observed and synced without rewriting or sending another
request; still-enabled registrations follow ordinary disablement. A lost live reply
also observes an already-persisted disabled result. This is reconciliation of a durable
disabled state while re-enablement is fenced, not replay of a session command. Finished
disable steps remain observation-only; renewed enablement then blocks removal.
The CLI preserves data and selected/pinned release files and directs users to
`puddle install daemon` for restoration. Persistent installations cannot reach the
legacy recursive deletion script. Application 25.20 enables coordinated `--purge`
with separate runtime stop consent (`--yes` also requires `--stop-runtimes`). It
retires every retained runtime under its launch/dispatch/owner claims and records
the kernel boot UUID after verified service removal. Because service absence and
exited rows do not prove escaped provider descendants ended, data deletion requires
a different kernel boot and explicit fresh dirty/unpushed worktree review. Exact
reviewed roots are quarantined and deleted without following links, at most 512
objects per helper call. The CLI continues only positively acknowledged batches,
bounded by 64 calls and 60 seconds; unknown/nonzero replies stop continuation.
The permanent installation/claim namespace, `bin` generations, controller record and
installation/update recovery records (including saved service definitions) remain.
Active `purge.json` fences startup,
installation and restoration after data detachment; final archival as `purged.json`
permits fresh installation. Unknown ownership, runtime records, Git state or kernel
boot evidence keep deletion blocked. Ordinary removal and updates need no reboot.
After completed purge, passive removal inspection identifies the retained service
installation as removed until explicit restoration. `puddle install daemon` reuses
the existing restoration journal and startup readiness path: prior-boot purge proof
permits ignoring obsolete process observations, the original service journal stays
unchanged, and a durable action recreates the supervisor marker. Configuration
restoration never restores deleted user data. Repeated install observes an existing
hand-off/readiness without starting the daemon again; historical purge evidence does
not override a later removal or completed restoration.
Complete platform/provider/reboot acceptance remains required. Successful runtime disposition or service unregistration
alone never authorises deleting a release, runtime record or home.
On a Windows home (stage 4, local only) the same coordinator removes one service: the
resident supervisor and its supervision. The review records the marker (`task` or
`detached`), for `task` the logon task's exported XML after checking that it is this
user's and has exactly the home's one action, and the supervisor's pid and creation
time. Stopping sends the supervisor `stop-connector` then `stop-daemon` and waits until
it reports both stopped and nothing serves the home's host pipe; the supervisor stays
resident so that `--stop-runtimes` stops reviewed owners through its `stop-runtime`.
Unregistration sends its `shutdown` once (retained owners keep running), then deletes
the task through `Unregister-ScheduledTask` only while its owner, action and exported
XML are unchanged, and requires Task Scheduler to report it absent; an unreadable Task
Scheduler is never absence, and a `detached` home's step is a verified no-op that keeps
its marker. The record directory must be owned by the user (or SYSTEM or
Administrators) with no other principal granted access; before a first removal creates
it, the home's own owner and DACL, which it will inherit, are checked instead, so a home
whose protection failed refuses before anything is recorded or stopped. An exported task
definition above 16 KiB is refused at review, so its base64 form always fits the one
environment variable that carries it to the later steps. Restoration re-registers the
recorded XML without `-Force`, so an existing task of the name refuses it, and
`puddle install daemon` then starts the selected daemon once through `--start-daemon`;
a later `puddle install daemon` on a home whose restoration already handed off asks the
helper again, so a lost start is made once after the authority probe, as on POSIX.
The supervisor refuses to start a daemon while a removal fence exists. `--purge` is
refused on Windows before anything is asked or run, the legacy deletion script is
never reached there (a Windows home without persistent markers is refused before any
probe, question, worktree sweep or frontend stop), and release collection is not
scheduled on Windows hosts: the daemon logs how many release trees it keeps instead.
The internal collection review under `host/installation/collection/` reads bounded
release/reference inventories while retaining installer/update/controller exclusion
and the update-writer claim. It pins selectors, retained runtime bindings and helper/
supervisor executables, update receipts/checkpoints and worker/recovery jobs even
outside bounded operation history, plus retained removal records. Ended bindings
still pin their build until descendant/asset retirement is proven. Unknown or unsafe
evidence prevents a review. The release inventory tolerates an owned regular `.DS_Store`
file in `bin/versions` that is not writable by other users, leaving it untouched; reference
directories and all other unexpected entries retain their strict validation.
Verified unreferenced generations become candidates after
seven days; the fingerprint binds their receipt, inode, reference list and candidate
set. The separate executor accepts at most 32 generations into a private serial
journal, rechecks references under the same exclusion, atomically quarantines each
exact inode and deletes at most 512 filesystem objects per invocation without
following links. Lost intent/rename/completion writes reconcile source/quarantine
evidence; unknown or replaced trees remain untouched. The collecting helper pins its
own build. Only the current and previous completed collection journals are retained.
Tests include killing the helper after quarantine and continuing under fresh process
claims. Mandatory daemon maintenance now invokes this executor outside the upkeep
it pauses, borrowing the current controller and retaining update/installer exclusion.
Terminal attach, input, resize and theme messages remain available during collection.
Daemon updates and shutdown fence this terminal traffic alongside other client requests.
It starts after 30 seconds, coalesces terminal-update observations with a five-minute
minimum between attempts and runs every 30 minutes when idle. Successful deletion
passes schedule another bounded pass after five minutes until a fresh review finds
no candidates, so partial quarantines and releases beyond the journal limit continue
without another startup or update. Each pass has a
five-second deadline and an aggregate reference-inventory budget of 16 MiB,
16,384 entries and 8,192 references; separate control/journal/proof reads retain
their existing per-record/action limits. Shutdown fences scheduling and drains the
pass before releasing runtime control or SQLite.

Reference retirement remains separate from deletion. A runtime's unchanged durable
launch fence must span different verified kernel boots before its executable
references retire; bindings, native conversations and replay history stay intact.
Completed updater/recovery jobs require ended-group and exact service-removal proof.
Terminal operation evidence is retained before bounded ledger eviction. Rollback
pins protect at least two successful operations per component; ambiguous archived
ordering retains all unretired candidates, rather than guessing from wall-clock
timestamps. Unknown evidence stays pinned. Isolated tests verify these paths and
live runtime/shell continuity; native service/reboot/provider acceptance remains
outstanding. Coordinated purge shares the bounded no-follow tree deletion helper.

Migration 032 records terminal generations per segment and explicitly selects each
placement's terminal owner. Runtime launches/switches update that selection in the
same transaction; a later legacy spawn records its own ownership instead of
mistaking old external history for its current screen. Existing application
WebSockets now attach to adopted owners for snapshots, input and resize. Each
viewer retains its exact placement, segment and generation. Snapshot cursors
exclude already-rendered output; bounded queues, disconnects and native switches
require fresh attachments. Input is ordered, bounded and split at UTF-8 boundaries;
an uncertain chunk abandons remaining queued input without replay. Authority is
rechecked after snapshot work and before each mutation. Historical placements
read their validated immutable checkpoints and reject input/resize.
Adopted owners now handle extra-shell creation/termination, captured-environment
purge and explicit session/project stop/archive. Per-runtime control queues retain
the caller's original placement and recheck its request lease before dispatch.
Shell creation inspects owner inventory and capture policy; captured values come
from the owner. Purge returns the exact owner count and waits for the retained
clear observation to commit. Migration 033 records stop intent before dispatch;
a lost acknowledgement is observed without retransmission, and explicit stops
suppress automatic recovery. Archive requires a complete clean owner exit,
including shells remaining after the main PTY exits. Worktree removal refuses
external bindings without confirmed clean exit/descendant cleanup, even with force.
Resume and migration still reject live external ownership with
`runtime_reconciliation_required`. Inspection alone never acknowledges events or
treats a connection failure as permission to retire an owner.
Port discovery now inspects authenticated owners for main/shell and provider-sidecar
roots, excluding their advertised internal ports. The existing local/SSH proxy
uses those results. Cached scans expire immediately on owner disconnect, terminal
or provider-state changes and native switches; scans also recheck the committed
placement after asynchronous process inspection. Historical, unbound or unreachable
owners never fall through to stale recorded PIDs or legacy PTYs. Cached owner
references are bounded across old placements. No new application/remote shape is
needed for this integration.
Independent owners also answer OSC 10/11 colour queries directly through their
PTY manager. Launch context seeds the last frontend-reported foreground/background
before spawning; adopted owners converge newer reports through private,
placement-fenced theme changes. Owners keep their colours through controller loss,
and a daemon with no new report does not clear them. Extra shells share the same
owner colours. Reconciliation inspects after a lost acknowledgement and skips
older owners whose state omits theme support. The existing application WebSocket
theme message and its last-report-wins policy are unchanged.
Provider owners retain one current attention condition with a stable UUID, native
segment and timestamp. Working again, a native switch or deliberate stop clears
it; unexpected main-agent exit replaces it with an exit condition. This is
replaceable owner state, not a historical notification journal. Migration 038
commits the inspected condition and a durable delivery claim per runtime, with
monotonic observation cursors. After reconciliation settles, the daemon delivers
only a current condition at most five minutes old through the existing
profile-filtered notification and connector paths. It rechecks placement, stop
intent and status after bounded preview work; claims precede emission, so restart
does not duplicate alerts. A crash after the claim can lose a notification; no
delivery acknowledgement or automatic resend is implied. Native previews remain
adapter-owned, with an exact-condition private terminal preview as fallback.
No preview body enters runtime metadata or public audit events. Terminal owners
reuse the foreground-agent monitor with process inspection restricted to their
main PTY. The optional private `terminal_agent` hint is transient; the daemon
exposes it only from the selected, connected owner. Explicit busy evidence arms
one idle alert, while a successful process scan can prove child exit even when
the shell remains running. Suspension, backgrounding and failed inspection clear
the hint without claiming exit. Extra shells cannot own the hint, and monitoring
never changes placement kind/status or adopts a native conversation. Foreground
agent exit conditions use the same retained attention and fenced delivery path;
deliberate stops remain silent.
Main-terminal OSC 0/1/2 titles now enter the owner's retained observation journal
with exact segment and terminal generation. The parser retains at most 4 KiB of
an unfinished sequence and resets at native switches; existing de-animation and
80-character display normalisation apply. Repeated titles coalesce only within
observation runs, never across lifecycle/control boundaries. Reconciliation
commits each title to its own placement with the observation cursor, preserving
user overrides and native conversation titles. Extra shells cannot rename the
placement. Existing session invalidation updates connected frontends.
On Windows the owner never journals the console's own title: a backslashed
absolute `.exe` path, or (K25) a title equal to the path of the main PTY's
launched program (the file its ConPTY lifecycle resolved and started), compared
without case, slash direction, surrounding quotes or a `\\?\` prefix. Both
checks read the whole title, before the 80-character cut. Every other title is
kept, and other platforms keep every title.
Default daemon composition routes terminal and interactive/headless agent
creation/resume through `RuntimeLauncher`, using `installed: true` to resolve
`runtime-current` anew on each launch. Explicit dependency overrides support
isolated tests; `runtime: false` is reserved for legacy migration fixtures. Resolve the release directory once,
read bounded version/protocol metadata and pin Node plus the entry point inside that
same tree. Incompatible majors and incomplete selections fail before intent or
command construction. Persist the selected build's actual protocol, including a
compatible newer minor, for exact adoption checks. The launcher writes a private validated
launch context and SQLite intent before one supervisor dispatch, holds a launch
claim through adoption, and waits for authenticated, reconciled readiness. Recovery
and service removal cannot retire a launch while that claim is held. A lost dispatch
reply is inspected without replay or fallback spawning; shutdown drains launches
before closing application writers. New owners retain the daemon environment below
captured values and command overrides, plus private shell-hook copies reused by
later shells. Missing pinned copies never fall back to mutable daemon hooks.
Interactive launches retain adapter-declared preset conversation ids separately
from resume refs. Providers that mint ids retain a bounded pre-launch snapshot in
private context; explicit recovery excludes those ids and refuses ambiguous new
candidates. Late discovery and resume recovery also hand the adapter that snapshot
as `priorRefs`, so an adapter that adopts only an id it saw appear (Antigravity)
can tell a new conversation from an older one. An unreadable record gives no
snapshot, and such an adapter then recovers nothing. An owner binds no ref for an
agent without a lifecycle channel, so for an adapter with `refsBySnapshot` the
daemon runs that late discovery itself while the session runs (K23 review): in a
10-second window after each fresh launch, holding the next launch of the account in
that folder until it ends, then after each line typed into the agent's terminal
(attempts over 30 seconds) and on each status change, an exit being the last look.
A session that synchronises natively (`native_sync: full`, K24) has its lifecycle
channel name the conversation, so nothing captures during its launch window and
the window looks only at its end. After that the capture stands in only while no
hook has named the conversation (K24 review), so a hook that never fires still
leaves the placement its ref. A known risk remains: if the owner loses the first
`SessionStart`, the capture binds that conversation and a later hook names another
in the same segment, the reconciler refuses that event.
It never claims, live or at a Resume, a ref that another placement of the account in
that folder could have opened: one with no ref, not archived, launched by an owner
whose snapshot is unreadable or lacks the ref. Archiving that placement lifts the
refusal. Live rebinding uses only the owner's exact lifecycle journal. Installed
version checks determine `native_sync`, including after offline switches; lifecycle
events alone never promote a fallback owner. Confirmed failed launches reconcile
their final records without another dispatch. Headless launches leave new native
identity unset until the first structured provider turn binds it.
Migration 035 stores private `puddlang_runtime_turns` mappings from run/operation
to exact runtime, turn, placement, segment and expected native ref before dispatch.
Profile and active-run checks precede dispatch and outcome consumption. Turn ids
increase across both owner observations and reserved operations; duplicate runner
operations are rejected. Lost admission replies trigger observation without prompt
replay. Callers consume committed private results. Daemon shutdown interrupts the
programme while preserving accepted owner turns; explicit cancellation targets only
the original turn/placement. Restart recovers the outcome without resuming the
programme. Migration 036 records `puddlang_runtime_spawns` in the same transaction
as its placement, then binds the exact runtime alongside launch intent. Durable
`puddlang_stop_requests` fence future spawns even if cancellation arrives before
placement creation. Undispatched programme placements become interrupted on boot
without automatic resume. Explicit manual resume remains available and does not
transfer programme ownership to the replacement. Cancellation and failed-spawn
cleanup target the recorded owner, including after a lost launch response;
`runtime_cleanup` programme events list unconfirmed runtime ids. Explicit repeated
cancellation retries those recorded stops; boot never replays uncertain stops.
Migration 037 marks private outcomes consumed only when their exact authorised
programme caller reads them, retaining recent results until capacity is needed.
Admission and reconciliation reclaim the oldest consumed terminal outcomes within
128 records/16 MiB per owner; running and unread outcomes remain protected.
Admission reserves worst-case encoded reply space before provider dispatch. Failed
intent or observation commits roll back reclamation. A separate durable turn
watermark prevents reuse after result or programme-history removal. Consumption
does not assert delivery to the runner, resume a programme or expose its reply in
public events. Full unread retention refuses new asks before dispatch. Migration
040 adds explicit, fingerprint-bound read/discard dispositions for finished runs.
Migration 041 adds host-wide accounting for 8,192 retained/reserved outcomes and
256 MiB of charged result JSON/reservations, alongside the per-owner limits.
Only confirmed unused reservations or outcomes proved absent by complete fenced
retirement evidence can release unused charges; uncertain work stays protected.
Bounded maintenance reclaims consumed outcomes without deleting their mappings,
watermarks or disposition audit. These are managed result capacities, not a bound
on physical SQLite storage.
Code-execution terminals use that same independent owner path, including their one-shot
command followed by an interactive shell. Migration 034 stores each canonical
managed run directory in `runtime_code_runs`, keyed by runtime id, atomically with
launch intent. Cleanup consults these references after daemon replacement and
retains files until that exact owner exits cleanly; failed/interrupted/unavailable
owners remain protected. External exit observation replaces legacy PTY callbacks
for those runs. Explicit terminal resume creates a shell and never repeats the
programme. The usual five completed-run retention limit excludes protected runs.
The transactional daemon updater preserves independent owners on supported
supervised hosts. Host-session fallback retains its explicit lifetime limitation;
native supervisor/provider and SSH/logout/reaper acceptance still govern the
continuity claims for those environments.

## 3. Data model (SQLite)

```sql
CREATE TABLE profiles (
  id TEXT PRIMARY KEY,                  -- 10 hex chars, like projects; opaque handle
  name TEXT NOT NULL UNIQUE,            -- display label only (e.g. "alice") — never keys files or URLs
  branch_prefix TEXT NOT NULL DEFAULT '',  -- app default "puddle/" (migration 008 + create); editable per profile, may be cleared to ""
  icon TEXT,                            -- optional lucide icon name (kebab-case); null → default person glyph (§11)
  icon_colour TEXT,                     -- optional theme-colour key the web maps to a text-* token; null → heading colour
  settings TEXT NOT NULL DEFAULT '{}',  -- profile-scope settings JSON (see §11 Settings)
  created_at TEXT NOT NULL
);

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  agent_type TEXT NOT NULL,             -- adapter id: 'claude-code' | 'codex' | 'opencode' | ...
  label TEXT NOT NULL,                  -- e.g. "personal", "org"
  config_dir TEXT NOT NULL,             -- under ~/.puddle/profiles/<profile_id>/accounts/
  skip_permissions_default INTEGER NOT NULL DEFAULT 0,  -- effective only when the profile's allowSkipPermissions gate is on (§11 Settings)
  logged_in INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(profile_id, agent_type, label)
);

CREATE TABLE repos (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,            -- canonical clone on the box
  default_base_branch TEXT NOT NULL DEFAULT '',  -- follows the clone's current branch unless pinned
  onboarding_notes TEXT,                -- user-authored standing setup rules, injected into every worktree onboarding (§4)
  fetch_enabled INTEGER NOT NULL DEFAULT 1,    -- master switch for all fetching on this repo (create-time and periodic)
  last_fetched_at TEXT
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,                  -- 10 hex chars: short, stable URL handle (/project/:id)
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  repo_id INTEGER NOT NULL REFERENCES repos(id),
  name TEXT NOT NULL,                   -- e.g. "teleop-latency"
  abbrev TEXT,                          -- ≤5-char uppercase rail label (12.1); NULL derives from name
  kind TEXT NOT NULL DEFAULT 'code',    -- 'code' or 'chat' (migration 056, §11 Chat projects)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(profile_id, name)
);

CREATE TABLE profile_states (            -- per-profile persisted workspace layout (see §11)
  profile_id TEXT PRIMARY KEY REFERENCES profiles(id),   -- layout follows identity, not browser or project
  ui_state TEXT NOT NULL,                -- JSON: layout tree, editor tabs, explorer pin, sidebar mode
  updated_at TEXT NOT NULL
);

CREATE TABLE agent_conversations (
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  agent_type TEXT NOT NULL,
  agent_session_ref TEXT NOT NULL,       -- immutable native conversation id
  native_cwd TEXT NOT NULL,              -- native store truth, not placement
  native_title TEXT,                     -- native name; puddle title stays on sessions
  parent_conversation_id INTEGER REFERENCES agent_conversations(id),
  preferred_account_id INTEGER REFERENCES accounts(id),
  native_created_at TEXT,
  native_updated_at TEXT,
  last_seen_at TEXT NOT NULL,
  missing_scan_count INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  history_registered INTEGER NOT NULL DEFAULT 0, -- native storage observed; startup identity alone is insufficient
  UNIQUE(profile_id, agent_type, agent_session_ref)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                  -- immutable puddle placement uuid
  project_id TEXT NOT NULL REFERENCES projects(id),
  account_id INTEGER REFERENCES accounts(id),  -- current/preferred launch account; NULL for terminals/huddles
  conversation_id INTEGER REFERENCES agent_conversations(id), -- NULL for terminals/huddles and retained migration aliases
  placement_alias_of TEXT REFERENCES sessions(id), -- preserves a legacy duplicate's UUID/logs/layout refs
  worktree_path TEXT NOT NULL,
  canonical_worktree_path TEXT NOT NULL,
  base_branch TEXT NOT NULL,
  branch TEXT NOT NULL,
  separate_branch INTEGER NOT NULL DEFAULT 1,
  branch_owned INTEGER NOT NULL DEFAULT 0, -- one placement owns worktree/branch-dependent actions
  kind TEXT NOT NULL DEFAULT 'agent',
  huddle_id TEXT,                       -- only huddles: 32 lowercase hex, scoped to project/canonical worktree
  agent_type TEXT,                      -- NULL for terminal/huddle sessions
  title TEXT,                           -- puddle user override; native title lives above
  status TEXT NOT NULL,
  native_sync TEXT,                     -- pending | full | fallback; NULL for terminals
  history_pending INTEGER NOT NULL DEFAULT 0, -- private temporary blank-launch bookkeeping
  skip_permissions INTEGER NOT NULL DEFAULT 0,
  session_env TEXT NOT NULL DEFAULT '{}',
  cwd TEXT,                             -- terminal-only, worktree-relative last prompt dir
  continue_pending TEXT,                -- a failed switch's continue message for the next Resume (migration 057, §5), never on the wire
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_activity_at TEXT
);

CREATE UNIQUE INDEX idx_sessions_conversation_placement
ON sessions(conversation_id, project_id, canonical_worktree_path)
WHERE conversation_id IS NOT NULL;

CREATE UNIQUE INDEX idx_sessions_branch_owner
ON sessions(canonical_worktree_path)
WHERE branch_owned = 1;

CREATE TABLE scratchpad (                -- per-profile Scratchpad: prompts + notes (see §11)
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  scope TEXT NOT NULL DEFAULT 'project', -- 'project' | 'profile' — a hard filter, not a hint
  project_id TEXT REFERENCES projects(id),      -- set iff scope='project' (store-enforced)
  title TEXT,                            -- optional short label; body's first line shown if absent
  body TEXT NOT NULL,                    -- plaintext, inserted verbatim
  tags TEXT NOT NULL DEFAULT '[]',       -- JSON array of free-form strings (filter chips)
  agent_type TEXT,                       -- optional agent association (filter)
  position REAL NOT NULL,                -- manual drag order; smaller = higher (top)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE layouts (                   -- saved layouts: named tiling-tree snapshots (see §11)
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  scope TEXT NOT NULL DEFAULT 'profile', -- 'project' | 'profile' — the layout mode at save time
  project_id TEXT REFERENCES projects(id),      -- set iff scope='project' (store-enforced)
  name TEXT NOT NULL,
  layout_tree TEXT,                      -- JSON LayoutNode (validated on read); NULL = empty workspace
  active_session TEXT,                   -- the URL-bound session at capture time
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE events (                    -- lifecycle audit trail
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  type TEXT NOT NULL,                    -- created|session_ref_captured|resumed|interrupted|exited|archived|...
  payload TEXT,                          -- JSON
  created_at TEXT NOT NULL
);

CREATE TABLE auto_continue_redecisions ( -- automatic continue's second decision at a reset (migration 058, §5), never on the wire
  runtime_id TEXT NOT NULL,              -- with limit_id, the owner's limit: one row per limit
  limit_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,           -- the account the limit was on
  segment_id TEXT NOT NULL,
  conversation_id INTEGER,               -- the exact native conversation decided for
  agent_session_ref TEXT,
  agent_model TEXT,                      -- the stored model at the first decision, null for none
  limit_model TEXT,                      -- the model the limit's text named (K19), null for none
  event_mark INTEGER NOT NULL,           -- the newest session event then: a later one of the owner's cancels
  reset_at TEXT NOT NULL,                -- the earliest known reset of the accounts that held it
  due_at TEXT NOT NULL,                  -- reset_at plus one minute
  stored_at TEXT NOT NULL,
  state TEXT NOT NULL,                   -- pending|consumed|cancelled|refused, never back to pending
  action TEXT,                           -- source|switch, once consumed
  reason TEXT,                           -- why it was cancelled or refused
  settled_at TEXT,
  PRIMARY KEY (runtime_id, limit_id)
);
```

SQLite is the source of truth; a live PTY is an ephemeral attachment to an internal stable runtime, and a session row is an immutable Puddle placement. Native identity, parentage, cwd, title, timestamps, and existence come from `agent_conversations`; the public `Session.agent_session_ref`, `agent_title`, parent id, and missing flag are produced by joining its placement to that row. The same conversation may have placements in several projects, but only once per project and canonical worktree. Catalogue-created duplicates never acquire branch ownership; an exact live switch transfers it. Migration 021 deduplicates native refs within the owning profile while preserving every Puddle UUID, placement title/status/environment, log/event reference, and saved-layout reference; exact legacy placement duplicates remain aliases of the canonical row.

All timestamps are ISO 8601 UTC. Git operations against a given repository (worktree add/remove, fetch, branch creation, source-control mutations) are **serialised through a mutex keyed by its canonical Git common directory** in the daemon — linked worktrees share the same ref/index lock domain, and concurrent Git writes otherwise race on Git's own lock files and fail spuriously.

## 4. Session state machine

### Huddle orchestration (implementation in progress)

Application 28.31 adds explicit saved-source validation through the IDE's
**Validate** dialog, CLI/MCP and local/SSH `POST /definitions/:id/validate` in the
huddle namespace. Requests declare project/worktree and optional fixture paths.
Reuse inactive source capture and authority; no runtime placement, provider,
project module execution or graph activation is needed. Normal inspect/discovery
remains lightweight metadata capture. Older clients/hosts retain graph-only checks.

Daemon `huddle/validation/` strips erasable TypeScript with the worker's Node
mechanism, then uses the bundled Acorn parser to inspect syntax, literal captured
imports, default wrapper kind, literal manifest path and declared entry functions.
Named aliases, namespace imports and top-level const declarations are supported;
computed/spread wrapper metadata and nonliteral dynamic imports cannot pass this
static check. Relative imports require exact captured extensions. Readout observation
declarations must match. This checks declarations, not all TypeScript types or
arbitrary top-level mutations; workers still enforce actual contracts and values.
Source code, configuration and dependencies are never imported during validation.

Optional contract fixtures are bounded JSON files below the selected huddle root.
Each format-1 document contains named cases with node id and input, resolved
parameter, completion-output or event-emission samples. Reuse runtime validators;
samples do not run scripts or assert that code produces the sample output. The
response identifies the captured source digest and each checked fixture's byte
digest/case count, with bounded node/file/path diagnostics. Saving or validation
does not grant activation. Executable component fixture testing remains a separate
trusted-code workflow; real-provider acceptance is still required.

Application 28.30 exposes readable built-in adapter source and **Make local copy**.
The existing component installer accepts `template: "builtin"` with a pinned
`builtin: {component, version}`, publishes editable `node.json`/`run.ts` files,
and returns their local manifest reference. The IDE changes only the selected
node's source in the ordinary graph draft, retaining id, settings, appearance and
connections. Save/Apply remain explicit. Undo restores the reference but keeps
published files; failed replies require inspection before another copy.

Local trigger copies declare `hostTrigger: {component, version}` and require
runtime `hostTriggerScripts: 1` plus the source's existing capabilities. Existing
timers, filesystem/Git observation and session/native-completion feeds retain
source lifecycle, durable cursors, admission and authority. They emit the same
raw root event identity; routing queues one ordinary HuddleNode invocation per
admitted event with `inputs.event`. Its emitted values follow the local output
contract and normal graph limits. Worker budgets, cancellation, retained history
and recovery use the existing invocation machinery. No second subscription runs.

Host parameter schemas, editors, required flags and capabilities must be retained;
defaults/descriptions and adapter output contracts/code can change. Additional
parameters reach the adapter only. Trigger adapters cannot dispatch agent actions;
connect an ordinary agent/script node for those. Entirely custom sources still use
HuddleTrigger subscriptions. A Result copy is a normal HuddleReadout recording its
inputs and a delivered receipt without an external action. The same editable
adapters ship in the authoring kit under `builtins/<component-id>/`.

Application 28.29 and private runtime `admission: 1` enable queue/coalesce/drop
event admission. `execution.queue` supplies the default; optional
`execution.triggerAdmission` maps trigger node ids to `{policy, maxQueuedEvents}`.
Graph and per-source pending limits both apply. Queue retains each event. Coalesce
replaces only the latest waiting execution for the same pinned source, port,
revision and activation; the original input remains immutable in retained history.
Drop records a skipped event if that source already has pending/running work or
a queue bound is reached. Running executions and ordinary agent lifecycle are
untouched. Default behavior remains queueing.

Every root event retains an execution identity, including policy cancellations.
Cancelled records keep a private dropped/superseded disposition, a replacement
execution id for coalescence, and a public error explaining why no nodes ran.
Event, cancellation/replacement, cursor and budgets commit in one transaction;
storage/budget refusal preserves the original waiting work and cursor. Duplicate
source ids return the retained outcome without another decision. Superseded
admissions retain their daily budget consumption; dropped events consume history
capacity but no daily execution budget. These policies are separate from a timer's
missed-occurrence policy. Existing history shapes remain unchanged, and capability
checks reject new policies on older runtimes before owner launch or activation.

Application 28.23 adds integration-secret references through parameter editor
`secret` and runtime `integrationSecrets: 1`. Private `huddle-integrations.json`
in the installation home grants exact profile/project/huddle/canonical-worktree
access to logical references. Require a bounded, same-user private regular file;
ambiguous grants and unavailable references fail with redacted diagnostics.
Start/Apply checks availability; independent worker startup rereads current values.
Only references enter source/revisions/bindings. Values travel in private startup
frames and appear in a frozen context map, never environment or command arguments.
Scripts, custom triggers, live and retained readout observation share the resolver.
Existing workers retain their values until interrupted/stopped; rotation does not
recall process memory. Secret-bearing workers redact logs and error/health/refusal
messages before persistence. Trusted adapters must keep credentials out of outputs,
cursors, receipts and prompts. Host configuration is edited directly; no browser
secret-value endpoint is exposed. See `docs/huddle/integrations.md`.

Application **28.16** adds local/SSH `POST
/api/huddle/:profile/sessions/:sid/auto-start` with `{target, expected, enabled}`.
`expected` is the inspected setting. Opt-in `include_auto_start=true` adds
`owner.auto_start` only for owners advertising **`autoStart: 1`**, which requires
`recovery: 1`. Private `auto-start` checks the exact generation, activation and
previous value, then changes only the retained preference. It does not arm a
stopped graph, advance generation or reset schedules/cursors. Old clients and
owners keep their previous shapes and controls.

The daemon's paginated startup pass recovers only opted-in, armed owners from a
verified earlier boot. It excludes archived placements/projects and retained Stop
requests, rechecks source/placement/storage and verifies the opt-in again under
recovery claims. Existing replacement intent prevents another launch after a lost
reply. Same-boot daemon replacement adopts surviving owners normally. The setting
belongs to the current run: Apply and Interrupt/Resume preserve it; Stop suppresses
auto-start, and a fresh Start defaults off. Agent `autoResume` configuration remains
independent. No database or ledger migration is needed. CLI/MCP gate on 28.16.

Application **28.15** adds explicit local/SSH huddle reboot recovery, `POST
/api/huddle/:profile/sessions/:sid/recover` with `{owner: {runtimeId, incarnation}}`.
Runtime inspection includes optional `recovery: {owner}` only when requested with
`include_recovery=true`; older clients keep the previous response shape. The target
is recorded evidence, not proof recovery is available. CLI/MCP gate on 28.15.

Optional owner `recovery: 1` accepts private launch `recovery` provenance: source
identity, source/current boot UUIDs, bounded ancestor identities and a SHA256 seed
digest. A verified later boot and existing retirement/state/revision claims fence
the source; its permanent retired record is preserved. Migration **51** records one
successor and ends predecessor resources atomically with replacement preparation.
The new owner verifies the pristine copied ledger before opening it and interrupts
in-flight scripts before scheduler construction. Pending roots, captured revisions,
trigger cursors, budgets and receipts survive. Historical operations retain their
original callers and are observation-only through descendants. No agent runtime
protocol or ledger format bump is needed. Application 28.16 adds explicit auto-start
as described above. Same-boot recovery and native reboot acceptance remain unfinished.

Format-1 huddle document contracts and graph/binding validation live in
`shared/api/huddle/` and `shared/huddle/validation/`. Each project worktree may
contain multiple `.puddle/huddle/<32-lowercase-hex-id>/` definitions. Their ids
match directory names; display names are independent. Nodes reference a pinned
builtin component or a local JSON manifest with an entry point and explicit
dependencies. Bindings distinguish literals from named variables. File/Git/session
operations require an explicit worktree binding. Typed feedback edges permit
bounded two-agent cycles; removing those edges must leave an acyclic graph.

Missing huddle placements in otherwise available projects expose retained graph
and layout text through the same local recovery/download UI. Graph tab controls
resolve source paths from the placement when available and retained buffers when
it is absent. Tab-button, keyboard and window close requests use the existing
review policy; even an empty missing-placement tab registers a close handler.
No host file or runtime mutation is required for recovery.

When a native window's project is unavailable, huddle tabs still expose retained
manifest/layout drafts through the existing local recovery/download surface.
Register their grouped close review with the ordinary window close coordinator;
keep/cancel preserves the drafts, and discard respects other logical views.
Recovery requires neither the project row nor a huddle owner and does not recreate
host files. CLI status and tab tooltips identify these placements as huddles.

For stopped huddles with a saved manual trigger, **Start and run** reviews the
saved revision, worktree, variables and one manual input together. Supporting
clients compose existing Start, revision review and Run requests (host 28.10+),
keeping one mutation pending throughout. Validate both inputs before Start and
verify its exact target, active revision and variables before sending the event.
Run remains conditional on the same owner generation/activation. Lost replies,
connection changes or competing controls require inspection, with no replay or
automatic rollback; Start may have armed automatic triggers even when manual
input was not sent. Separate Start and Run controls remain available.

Prompt settings offer an on-demand local preview using sample JSON. The IDE and
shipped agent/Format text sources share the standard `{{input}}` /
`{{input.field}}` formatter, with missing-field and 128 KiB UTF-8 output errors.
Substitutions do not evaluate code or recursively expand inserted text. Variable
templates use an explicitly labelled default or a user-entered sample; private
host bindings are never fetched for preview. Samples are not persisted or sent.
Custom script formatters remain editable and may differ from this standard preview.
No protocol change is required.

The node inspector also previews resolved settings from the current graph draft
and local sample variables, sharing Start/Apply's parameter resolver. Missing or
invalid variables and parameter values are shown before execution. Samples are
not saved or used as Start input. Worktree/account/session values in this preview
are requested selectors; host activation still resolves and admits the actual
resources. Active revision shows the captured runtime bindings.

Application 28.27 adds optional `template: "manual" | "review-loop"` to inactive
huddle creation. Omission creates the existing blank graph. Shared data-only starter
builders under `shared/huddle/templates/graphs/` compose the existing editable node
catalogue, layout, README and input fixture; the daemon publishes them before the
manifest and stopped placement. New huddle, CLI/MCP and authoring kit share those
files. Manual flow wires Run → Transform → Result. Two-agent review wires Run →
Coder → Reviewer with five-round feedback while `complete` is false; Condition
forwards only approval to Result. It has a ten-turn bound, single execution and
explicit canonical worktree parameters. Agent parameters are intentionally unset:
the user must choose sessions before validation/Start can succeed. No implicit
account/session selection, agent spawn or activation occurs during creation.
Application 28.26 adds explicit same-worktree duplication through local/SSH
`POST /api/huddle/:profile/definitions/:id/duplicate`, New huddle's source selector,
`pudl huddle duplicate` and `huddle_duplicate`. Require a name and reviewed saved
`expected_digest`, a registered canonical worktree, current profile authority,
storage admission and a capable selected runtime. Allocate a fresh random 32-hex
id with exclusive directory creation and bounded collision retries. Copy all bounded
ordinary UTF-8 source files (including unreferenced components, docs and fixtures),
empty directories and layout; reject links, non-regular files and unstable capture.
Limits are 128 files, 256 entries, 256 KiB/file and 4 MiB total. Preserve source text
except the rewritten manifest id/name. Literal resource bindings remain unchanged;
private run state, installation bindings and secret grants are never copied.
Create one stopped placement without starting or changing either owner. Publish the
new manifest last; failed publication/placement leaves discoverable files for
inspection and explicit opening. Lost replies are not retried automatically.

Daemon `huddle/definitions/` performs data-only discovery and bounded source
capture with revision hashes, rejecting symlink/traversal escapes and detected
concurrent edits. It does not execute scripts or create runtime/session records.
Shared event/delivery contracts retain exact turn identity and separate unknown
delivery from success. The internal `puddlang/huddle/` node boundary validates
inputs, settings, outputs and acknowledged event emissions, with immutable values
and cancellation checks. Local readout execution and custom trigger subscriptions
are described below. `pudl run` does not expose the huddle import yet.
`runtime/huddle/state/` supplies the private owner-local SQLite ledger: atomic
trigger/cursor admission, bounded node attempts and outbox routing, retained
execution budgets and single-consumption operation intent. Capacity reservations
protect accepted outcomes. Recovery after outgoing-worker fencing interrupts
script attempts and preserves unknown consumed operations without replay. The
ledger is composed by the independent huddle process; provider dispatch is described below. Its format
and isolated crash evidence are tracked in acceptance. Internal graph routing in
`runtime/huddle/execution/` commits trigger/output fan-out and join admission
atomically. Joins correlate execution and activation; each explicit event emission
and feedback iteration creates a separate activation. Application 28.9 and optional
`executionInputs: 1` add explicit input `scope: "execution"`: one immutable delivery
per execution/node/port, retained under private `execution-inputs` records. It
supplies waiting and future activations but never creates a cohort by itself.
Competing deliveries fail even if values match; exact replay stays idempotent.
Pinning and admission of every newly ready join commit with the originating
emission, including budget/capacity rollback. These ports must be required on an
`all` component with a normal required input; outputs and feedback destinations
cannot use this scope. Ordinary joins keep their activation semantics. Feedback checks actual
boolean exit conditions and finite round limits. Waiting joins and failed nodes
prevent successful completion. The internal scheduler drives local scripts,
manual events and result readouts, including cancellation and explicit feedback
limit failure; the independent production launcher/adopter now integrates this
scheduler, while provider bridges and native continuity acceptance remain open.
`runtime/huddle/workers/` supplies isolated captured-source script execution with
bounded framed transport, acknowledged owner calls, cancellation and exit
observation. Source preparation rechecks the revision digest; imports use the
declared component closure and the pinned HuddleNode/puddlang/zod helpers.
The existing single-file runner shares its provider-neutral agent client with
these workers. Archive builds bundle and smoke-test the new helper entries.
Application 28.25 adds editable Transform, Format text, Condition, Merge and Join
scripts through the same template installer and generated inspector. Transform
starts as an identity mapping for source editing. Format text shares agent prompt
substitution and its 128 KiB bound. Condition follows an explicit own-property path,
compares JSON values without coercion and emits one optional completion branch;
missing fields fail. Merge uses `any` activation and forwards each arrival, while
Join uses `all` activation to combine only matching execution/activation inputs.
There is no latest-value joining or deduplication by a Merge. These scripts inherit
ordinary invocation/concurrency/value bounds and require no new owner capability.
The authoring kit ships identical source and a full branching/merge/fan-out/join
example; bounded feedback continues to use declared graph edges and root budgets.
Application 28.22 adds the editable Write report template to the existing node
catalogue. It requires an explicit worktree and relative path, writes at most
256 KiB of text/JSON, and publishes a synced temporary file through an exclusive
hard link. Existing destinations are preserved; no overwrite/append is implied.
The existing durable readout operation retains intent before evaluation. An
uncertain result can be observed by comparing exact intended contents; this proves
desired state, not writer identity. Observation never creates directories or files.
Metadata paths, traversal and symlink parents are rejected. Custom code remains
trusted host code, not a filesystem sandbox. Filetree output exclusions must cover
the report directory explicitly. The authoring kit ships the same editable source.
Application 28.5 adds local readout delivery declarations; optional `readouts: 1`
gates supporting owners. `HuddleReadout` accepts immutable joined inputs and the
exact scoped source event, revision, invocation and idempotency key. Delivery policy
declares idempotency, observation and cancellation support. The owner consumes a
durable `readout` operation before project-source evaluation, retaining known
receipts/refusals or unknown outcomes without replay. Completion outputs require a
delivered receipt, matching owner acknowledgement and successful worker exit.
Readouts reuse captured closures, the worker pool, memory/transport/log bounds and
declared agent-resource bridge. Signal cancellation gives bounded cleanup without
proving absence of delivery. Application 28.6 and optional `readoutObservation: 1`
expose explicit local/SSH observation through the history panel. A reviewed exact
owner/activation and operation id select the original retained adapter and envelope,
even after source edits or Apply. Only consumed unknown readouts in ended executions
are eligible. Observation shares worker/memory limits and cancellation with a
30-second deadline, rejects agent operations/events, and retains known receipts
without resending or continuing the graph. Acceptance is separate from completion;
lost replies and history refresh never trigger another worker. Application 28.21 adds explicit retained readout observation after confirmed clean
owner shutdown. The daemon reuses the captured observation worker and original
ledger under runtime retirement/revision/writer claims, with one bounded worker
and maintenance/shutdown draining. No graph or owner is restarted. Retained-history
reads may opt into delivery-check offers; the separate observe-retained endpoint
requires exact owner/operation identity. Missing editable source is supported.
Interrupted owners require existing recovery before observation. Automatic Linux
owner-crash recovery and macOS coalition recovery are described below; detached
host lifetimes retain reboot-only recovery.
Application 28.7 and optional runtime `customTriggers: 1` add project-local
HuddleTrigger subscriptions under `runtime/huddle/triggers/custom/`. Captured
manifest policy declares `continue|fresh` resume. Up to eight independent bounded
workers retain source cursors in the private ledger; accepted root events and
cursor advancement commit together. Scoped stable ids deduplicate lost acknowledgements
without rewinding progress. Checkpoints record baselines/empty pages without graph
work. Apply creates a fresh source namespace; Resume follows the declared policy.
Workers survive controller/frontend disconnection and share managed host memory
admission, bounded calls/logs and positive-exit lifecycle fencing. Startup has a
ten-second deadline; opened subscriptions have no lifetime request/deadline cap.
Source gaps stop only that adapter. Unknown termination or persistence failure
blocks clean owner retirement. Trigger workers cannot dispatch agent operations.
Opt-in `include_custom_triggers=true` runtime inspection exposes cursor-free health
to the IDE while preserving older strict response shapes. See
[custom trigger usage](docs/huddle/triggers.md) and the acceptance document for limits.
Application 28.14 adds Resume agent and Restart agent node templates. Their
`lifecycle` contract declaration pins session/conversation/worktree resources and
requires owner `lifecycle: 1`. The shared operation dispatcher calls normal
SessionService resume and inspected runtime restart; no second lifecycle manager
or provider status detector is introduced. Migration 50 records one host attempt,
restart impact review, atomically attributed replacement runtime and readiness
receipt. Reconnect observes recorded outcomes without dispatching again. Returned
handles support exact asks in the same execution; these existing sessions never
become huddle-owned spawns. Source edits stay inactive until Start/Apply.

Migration 48 adds host-side `huddle_runtime_spawns`. Private creation callers
record a huddle operation's placement in the session transaction and bind its exact
runtime in launch preparation before supervisor dispatch. The intent binds owner,
execution, invocation, activation, revision and resolved account/provider/mode/
project/worktree settings. Existing login/permission/worktree admission stays in
SessionService; managed creation permits independent agents in existing worktrees,
with task prompts reserved for separate exact asks. Stop intent fences unbound
launches, and boot excludes undispatched huddle placements from automatic resume.
Retained ownership never follows a replacement runtime in the same placement.
Per-execution/owner/host retention caps refuse new work without dropping consumed
identities. This is a host integration foundation; no spawn role capability or
network operation is advertised until mailbox, result settlement and cleanup are
connected. Migration 49 adds bounded spawn readiness outcomes and consumed cleanup
attempts. `huddle/operations/spawns/service.ts` now dispatches through SessionService
and observes exact live identity, placement/segment and native-control readiness
before retaining a receipt. Retained results remain historical after the agent ends.
Explicit cleanup uses the existing queued RuntimeControls stop path, with current
private authority and one exact-owner attempt; uncertain replies remain observation
only. Cleanup never follows a replacement in the original placement. Source/daemon
loss alone does not stop an accepted agent. The internal owner spawn outbox under
`runtime/huddle/operations/spawns/` now validates declared resolved account/provider/
project/worktree resources, records single-consumption claims and spends retained
execution/daily spawn budgets. Settlement verifies the original request receipt and
saves readiness before replying to the worker. Unknown outcomes remain reconcilable
after interruption without restarting script work. Execution-scoped dynamic handles
can feed later attach/ask invocations with matching worktree/session declarations;
other executions need explicit session bindings. Ask and spawn waits share bounded
memory/cancellation through `operations/pending.ts`. Existing executions retain their
original activation across Apply. These components are verified together with real
isolated node/agent workers. The independent owner now serves separate private
`spawn-page`, `spawn-claim`, `spawn-settle` and `spawn-unavailable` messages through
the same authenticated controller connection and bounded sequenced request queue.
Client and server require the optional `spawns: 1` contract, which also
requires `operations: 2`; default runtime/daemon metadata now advertises it. Existing
ask messages and older-owner capabilities are unchanged. Lifecycle changes fence
new claims while retained late results remain settleable without continuing scripts.
Real owner/node/agent process tests cover disconnect/reconnect and lost replies.
The daemon now composes automatic spawn dispatch with the existing ask queue.
Both lanes share the four-scan/four-page-pass/64-task limits and maintenance gate;
`dispatch/turns.ts` and `dispatch/spawns.ts` own their separate operation semantics.
Only a fresh exact owner claim permits creation. Later observation reconciles retained
readiness, including after controller connection/reconciler replacement. Lost
settlement replies require owner-ledger observation before another settlement.
A definite refusal requires an ended host call with no admitted or pending creation;
consumed claims with missing host evidence never authorise replay. Controller loss
or maintenance does not stop accepted agents. Start/Apply now resolve declared
account/provider/project resources alongside canonical registered worktrees.
Accounts use explicit positive safe integer ids (numeric or canonical decimal
strings), must be logged in in the current profile, and need a matching declared
provider with scripted-turn support. Project bindings remain scoped to the huddle's
project; account labels and implicit current/default selections are unavailable.
Admission rechecks these choices after asynchronous preparation and before dispatch;
Apply retains earlier activations' bindings. Launch, Apply and independent owner
admission reject graphs declaring these resource editors without `spawns: 1`.
Owned-agent cleanup is now retained separately from readiness under owner ledger
`spawn-cleanup` records, reserved atomically with each spawn. Successful executions
retain agents; failed/cancelled executions request their own cleanup, while explicit
Interrupt/Stop requests all retained owned agents, including completed executions.
Unconsumed spawns are fenced locally. The shared dispatcher observes each pending
cleanup through the existing exact-runtime host stop service, then acknowledges
`spawn-cleanup-settle`; lost replies never grant another stop. Bounded failure
reports use `spawn-cleanup-unavailable`. Pending cleanup survives controller loss,
appears in owner failure inspection and blocks rearming. Stop waits for confirmed
cleanup without occupying the private command queue, then releases owner claims only
after the ordinary worker/process exit checks. Deadline failure notifies the host
even while another execution continues. Attached agents keep their existing exact
ask-cancellation policy. Cleanup uses each execution's captured policy:
`stop-owned` is the default; explicit `retain-owned` releases the cleanup reservation
and leaves consumed agents running, without authorising new creation or replay.
Apply cannot retroactively change earlier executions' policies. Resume/restart
nodes and native-provider acceptance remain unfinished.
Private immutable revision documents and compare-and-swap activation records
separate source publication from Apply/arming. Managed executions retain their
accepted revision, variable values and resource bindings across later Apply.
The scheduler starts isolated workers under root/node concurrency limits, wakes
on events/deadlines and releases idle graph caches. Interruption fences admission,
cancels queued roots and observes child exit; unknown termination blocks dispatch.
The optional `timers: 1` role capability adds interval triggers under
`runtime/huddle/triggers/`. One owner deadline timer admits bounded occurrences
without a renderer or daemon controller. UTC anchors and generation-scoped progress
live in `intervals/current`; event/cursor/schedule progress commit together. Start,
Resume and armed Apply start fresh schedules. Interrupt/Stop disarm; missing source
or exhausted admission stops the timer and reports owner failure. Coalesce, skip
and bounded catch-up describe missed timer occurrences, independently of graph queue
policy. Timers share host memory admission and execution/storage budgets.
Optional `calendar: 1` adds daily/selected-weekday IANA-timezone schedules and exact
one-off date/time nodes. `triggers/calendar/` uses daemon-only Temporal conversion:
skip nonexistent local times and choose the earlier repeated time. Calendar/date
state lives in `schedules/current`; progress/disposition and event admission commit
atomically. Calendar Resume excludes paused time and preserves the consumed instant
through clock rollback. One-off consumption persists within an activation; Apply
and a new Start create fresh activation intent and can fire a past date again.
A single timer serves all time sources, with bounded plans and a 366-day calendar
lookback; larger gaps fail visibly.
Application 28.28 exposes **Monthly / yearly** (`puddle.trigger.calendar-date`),
requiring private runtime `calendar: 2`. Choose months 1–12 and day 1–31; missing
dates are skipped, including February 29 in non-leap years. Impossible month/day
selections are rejected before activation. This source shares timezone/DST,
coalesce/skip/catch-up and atomic cursor admission with Calendar. Search visits
at most 109 month slots across a nine-year bound, covering the eight-year leap-day
gap at a non-leap century. No daily scan across those years or extra timer is added.
Calendar-1 graphs and retained owners remain supported; older candidates cannot
adopt calendar-2 owners. The IDE omits this new node on pre-28.28 hosts.
Optional `filetree: 1` adds owner-managed directory watches and bounded metadata
reconciliation under `triggers/filetree/`. Explicit registered worktree bindings,
relative directories, glob filters and declared output exclusions scope observation.
Regular-file net changes use durable 64-change batches; `state/filetrees.ts` retains
bounded baseline/pending snapshots and batch progress atomically with admission.
Start/Resume/armed Apply establish new baselines; paused changes do not replay.
Source/root loss, watch/scan failure and exhausted budgets stop automatic admission
with a visible gap. Cancellation fences scans, and clean owner shutdown waits for
settlement before releasing resources.
Optional `git: 1` adds worktree HEAD and ref observation under `triggers/git/`.
Shared common-directory reads/watches deduplicate linked-worktree invalidations;
HEAD retains symbolic target as well as object ID. Bounded net changes preserve
old/new OIDs, including annotated tags and force updates. Eight `git-sources`
ledger slots retain baseline/pending snapshots and atomic 64-change batch progress.
Fresh Start/Resume/armed Apply baselines exclude paused changes. Cancellation owns
Git subprocesses until close and prevents clean retirement before scan settlement.
Migration 47 supplies a bounded host session-observation feed under
`huddle/triggers/sessions/`. Database triggers atomically retain placement creation,
changed statuses and selected lifecycle audits, with exact observed worktree scope.
A persistent epoch/head/loss floor distinguishes baseline reads from expired cursors;
count/byte-bounded private pages never claim missing history was caught up. Status
observations do not establish native turn completion. Optional `sessionEvents: 1`
adds `puddle.trigger.session@1` with explicit worktree, optional selected agent or
terminal (including stopped/archived placements), event/kind/status filters and eight
retained owner source slots. Private source/page delivery rechecks authenticated
owner/project/worktree scope, participates in maintenance drain and resumes from
retained cursors after controller replacement. A page and all admitted roots commit
atomically. Start/Resume/armed Apply take a host baseline after queued control review;
paused observations are excluded. Lost acknowledgements cause cursor observation,
not blind redelivery. Stale activation/generation/cursor requests cannot poison a new
subscription; genuine gaps/resource failures stop automatic admission visibly. Host
observations can catch up only within retained feed history; this does not manufacture
transitions the daemon never recorded. Runtime protocol 1.2 now supplies a separate bounded native-turn source described
below; completion-node delivery, full per-trigger health/backlog inspection and
custom adapters remain unfinished.

Ordinary agent owners retain `native-turns.json` separately from their essential
controller event journal. `runtime/state/native-turns/` bounds it to 128 observations
and 2 MiB, with epoch/head/loss floor and independent cursors. Private `native-turns`
reads return at most 16 records, explicit gaps and persistence status. Ordinary event
acknowledgement cannot reclaim this stream. Buffered records and write snapshots
spend managed memory; failed retention advances a visible loss floor, while failed
persistence remains pending and retries with backoff. These failures do not own
agent PTY lifetime. The new state fields are optional, ordinary event kinds and
launch seeds are unchanged, and old controllers remain compatible.

Hook-based interactive controls report exact started/completed/failed/interrupted
turns. They reject foreign native identities, deduplicate active starts and terminate
observations on human takeover, cancellation or native conversation changes. A late
completion cannot become the old ask's successful result. An unmatched completion
marks missing source history unless its terminal outcome remains retained. Records
carry the exact native-hook turn/conversation id, segment and currently bound session
(or null before placement adoption), observed time, bounded result and origin.
`start-turn.origin` carries optional huddle/execution/operation ids only to runtime
1.2+; immutable ask context is captured by the adapter at admission. Unknown origin
is explicit, never guessed from a currently active ask. The adapter records
no successful completion for an ask acknowledged after it ended: bounded retired
attribution retains its origin and marks interruption. Attribution-capacity loss
marks a gap and unknown origin for subsequent unmatched starts. The adapter advertises
`native_turn_events: 1` only when its exact observation path exists. Huddle
native-completion delivery is described below; this source foundation alone
does not enable a public completion trigger or claim native/reboot acceptance.
Headless controls now report the same stream for all four existing provider drivers.
Each native invocation uses its private `command:<uuid>` correlation key, not a
claimed provider-issued turn id. Native conversation binding precedes publication;
successful completion requires both a native result and process exit 0. Immutable
ask context identifies automation. Cancellation emits interruption even if a result
already arrived; failed binding closes later ask admission and cannot assign the
result to an unbound placement. A bounded managed observation charge reports a gap
on capacity refusal without preventing the ordinary command from completing.
Interactive Codex uses `agents/codex/turns/` to correlate source turns with exact
injected RPC/native ids before classifying automation or external input. Bounded
unanswered contexts retain cancellation and immutable huddle origins; early native
results wait for attribution. Missing admission, exhausted buffers and lost scope
report gaps. Native conversation changes finish old observations before changing
the runtime segment. Trusted in-process signal delivery preserves this ordering,
including within native batches; a retained per-frame cursor prevents partial
capacity retries from replaying observed messages. Legacy loopback delivery remains
supported without advertising Codex source observation. Native-provider acceptance
remains pending; host dispatch now reads this source as described below.
An internal completion-admission core under `runtime/huddle/state/completions.ts`
now retains eight exact target/cursor slots. It commits contiguous durable pages
and external-completion roots atomically, rejects scope/generation changes and
never turns automated or unknown-origin results into fresh executions. Replies
must fit the existing huddle JSON envelope limit without truncation. Same-generation
reinitialisation preserves progress; a fresh arming generation can replace targets.
Optional `completionEvents: 1` now enables private owner source/page/unavailable
controls and Arm/Apply baselines. Validate targets before lifecycle mutation;
stale sources reject before the current-source failure path. Subscriptions and
admission workspace use managed memory, and lifecycle changes fence asynchronous
refresh continuations. The owner scheduler shares its captured component catalogue
with feature validation, source capture and the editor through `coreHuddleComponents`.
Turn completed nodes expose required worktree/live-agent settings; binding admission
uses observation authority without requiring an automated ask bridge. Optional
`completionPlans: 1` adds read-only plans for retained or proposed
activations, allowing Resume to use current settings. Host controls capture baselines
after queued review, checking exact owner/project/worktree/native identity and
runtime/provider source support before and after read-only inspection. Recheck all
targets before one lifecycle send; lost reads never authorise another action. Older
event-only owners receive no plan request. The daemon completion dispatcher now
observes supporting owners and delivers from fresh durable cursors, checking exact
scope/target authority around asynchronous native reads. Lost acknowledgements
require fresh cursor observation; disconnects, refused reads and pending writes
retry with bounded backoff, while confirmed identity changes/gaps fail visibly.
One active-subscription host tick, four concurrent owner scans and four page passes
bound polling; stopped huddles do not poll and idle native heads omit page reads.
Maintenance fences and drains delivery before runtime observation stops. Host
launch/Apply requires both completion capabilities; older event-only owners retain
their existing private protocol. Application 28.20 and optional `nativeFeedback: 1` add opt-in native-confirmed asks.
A script manifest names a completion-trigger parameter with `nativeCompletion`;
`agent.askNative()` waits for the ordinary ask receipt and its exact attributed
native event, using the existing agent lifecycle and completion feed. Private
`native-completions` evidence is reserved with operation intent and committed
with source cursors. Matching turn, conversation and reply digest resolve once
in the original execution; automated events never become fresh roots. Source
replacement, gaps and interruption reject waits without replay. Both event/result
arrival orders are supported. Editable prompt/review templates expose a completion
selector; normal graph feedback/turn/time limits still apply.
Ask/spawn admission now stores the exact caller identity in private ledger
`operation-origins`, atomically with operation intent and spawn cleanup reservation.
Each immutable format-1 record binds the operation key, parent execution and
invocation to the original runtime/incarnation/launch/profile/project/session/worktree.
It shares the ledger's record/byte allowance; capacity or identity refusal rolls
back all admission writes. Duplicate ids cannot substitute or discard recorded
provenance. Mailbox pages, receipt settlement and spawn cleanup use the recorded
caller even when a mailbox is reconstructed with a different current identity.
Legacy rows remain unchanged and use their original immutable launch identity;
future owner recovery must preserve that fallback rather than invent provenance.
No application/private-owner wire shape, runtime capability or ledger version
changes. This is a recovery prerequisite: replacement launch, old-child fencing,
subscription restoration and recovery-specific host receipt authority remain
unfinished, and no new restart/auto-start path is enabled.

The runtime entry point selects a separate huddle owner from a strict private launch
record. It reuses runtime/memory claims, host grants and lifetime checks; consumes
launch intent once; and provides bounded authenticated controller commands.
Controller loss leaves local scripts running; a replacement observes retained
results without replay. Managed graph, transport and worker capacity spends the
common host allowance. Shutdown retains ownership until worker exit is confirmed.
Host operation authority, complete resource
accounting and service-scope recovery remain integration work. Retained auto-start
intent alone provides no reboot promise.
Archives separately declare huddle role/format support in `RUNTIME_CAPABILITIES.json`.
Pinned selection checks require that metadata and complete helpers; private launch
and live handshake capabilities must match. Ordinary runtime selection and
`HOST_CAPABILITIES.json` remain compatible. Application protocol 27.0 adds the
third session kind and its definition id; older clients require a coordinated
frontend/daemon update. Migration 43 gives huddles an immutable project/canonical
worktree/definition identity and a role in the common runtime inventory. They have
no placement-level provider, conversation, owned branch or terminal segment.
The huddle placement addition preserves ordinary agent/terminal launch fingerprints
and control semantics; native turn observation uses additive runtime protocol 1.2. The internal placement store does not launch an owner or grant project
authority. Application 27.1 exposes local/SSH inactive authoring through
`/api/huddle/:profile`: availability, definition discovery/inspection, blank
creation and placement opening. The service resolves an explicit registered
project/worktree under the repository lock, checks profile/request authority and
storage, and rechecks installed runtime support before source and placement writes.
Creation saves `.puddle/huddle/<random-32-hex-id>/huddle.json`; repeated open returns
one placement. Read-only inspection and existing placement opens remain available
with an unsupported runtime default. A source publication followed by failed
placement admission leaves discoverable files; lost create replies must not cause
automatic creation retries. No owner launches or trigger admissions occur during
creation/opening. Remote profile leases are denied. Application 28.0 adds a
closed-union huddle tab and sidebar creation/opening, including the collapsed rail
and project menus. Session creation trays order Agent, Terminal, Huddle, then Search
in expanded and collapsed forms. Huddle content renders saved nodes/ports/wires, a list/inspector
and ordinary editor source links. The IDE uses shared icon-action island trays,
floating over the full canvas without an opaque toolbar row,
with lifecycle actions right-aligned and Interrupt always visible (disabled when
unavailable). Graph navigation floats at the bottom left; draft-recovery notices
remain right-aligned at the bottom right. The title is already carried by the tab.
One editing panel overlays the graph at a time: the grouped, coloured node catalogue
with a fixed search field, connections, execution settings, or the node inspector.
New catalogue nodes persist the group's colour and matching icon as their appearance.
The node picker has 63 glyphs plus Default, includes every default catalogue icon,
and uses glyphs outside the user/host sets for the remaining slots. Legacy saved
profile glyphs remain readable without occupying picker slots.
Inspector sections use nested islands and shared Puddle dropdowns. Existing shared
tray/overlay animations respect application and system reduced-motion settings.
Validation and dirty-source action blockers use notifications instead of permanent
canvas banners; source conflict comparison remains explicitly accessible.

The whole node body supports dragging and tap-to-inspect; sockets retain wiring.
Names edit inline (Enter/blur commits, Escape cancels); icons open the shared picker
anchored to the node. Explicit node colours tint the surface/outline and carry
through text, icons and ports, independently of host selection accents.
Application 28.34 adds optional bounded `layout.json` `labels` keyed by stable node
id, sharing layout undo/save/conflict handling; label editing requires that host
feature. Labels do not change component contracts or runtime node identity.
Canvas scrollbars stay hidden. Mouse/trackpad swipe, touch pan/pinch, keyboard pan
and Command/Ctrl-scroll use the persisted logical camera. Pinch/modified zoom hold
a fixed anchor and suppress competing pan events, including brief inertial tails;
the PDF/LaTeX preview shares the same input-intent guard. No OS page zoom is triggered
by gestures inside these surfaces. Manifest graph edits now share the source file's
Monaco model, drafts, undo, conditional saves and conflict review. Node creation,
connection selectors, deletion, parameter bindings and appearance controls are
available. Application 28.4 adds pointer/touch node movement, arrow-key movement,
position fields, background panning and fit controls. Positions edit a shared
`layout.json` model with its own undo history; one completed drag is one edit,
and cancelled or stale-layout gestures cannot overwrite source changes. A missing
layout starts as a clean virtual document only after sibling definition validation;
an explicit Save uses `expected_mtime_ms: -1` for exclusive creation. Existing files
still use ordinary conditional saves. Source and layout saves are independent;
their combined save action does not promise a multi-file transaction. Huddle dirty
markers, close review, retained models and transfer/arrangement capture hold both
documents; archive retains both source tabs. Canvas sockets support pointer/touch
dragging and click/keyboard connection creation; selectable wires expose disconnect.
These edits share manifest undo, reject duplicate/incompatible routes and cancel on
concurrent source edits. Connection settings use the shared Puddle toggle for bounded
feedback. Cycles remain editable drafts with normal bounded-feedback
validation before execution. `huddle/view/` retains logical camera coordinates,
zoom, node/edge selection and graph/list mode by transport/profile/layout/pane/tab
and immutable placement identity. Huddles receive the same tab view context as
editors. Same-window moves copy the source view to new pane keys; existing duplicate
views remain independent. Named view state joins desktop capture, detach/dock and
recovery, with no native contract changes. Browser huddle views opt into bounded
sessionStorage (500 entries/1 MiB), throttled writes and pagehide flush; storage
failure retains in-memory navigation. Restore validates the private format and
ignores invalid/obsolete state. Resize/hidden-pane clamping does not overwrite the
desired camera; callbacks are disposed before remount and cannot write into a
different host/profile. Navigation never changes graph/layout source or runtime
state. `canvas/visibility/` culls off-screen islands and wires using the actual
clamped viewport with 200 screen pixels of overscan. Scroll observation coalesces
into one animation frame and disposes its pending callback/resize observer on
unmount. Selected/focused objects and active drag/connection sources stay mounted;
wire control-point hulls retain crossing and backward curves even with both nodes
off screen. Fit graph can render the whole graph; Node list and the connection
inspector still address all objects. Huddle previews, source/revision
review, trigger health and execution history use the shared `Disclosure` chevron
control, retaining native keyboard/expanded-state semantics and lazy preview content.
Application 28.12 adds a bounded recorded-owner catalogue and retained history
under huddle session `/history/owners` and `/history/retained` POST routes. Catalogue
requests page newest-first by recorded creation time plus runtime id; replies are
labelled `recorded-bindings`. Retained requests name the exact runtime/incarnation,
collection/cursor and execution parent and return `retained-ledger`, read time and
the existing public history projection. They require current profile/placement
authority and matching immutable binding, private launch and ledger identities,
but no installed/connected owner or project source. A supporting daemon is still
required. No execution outcome changes and no adoption, provider call or readout
reconciliation occurs. Private inputs, operation targets and launch evidence stay
private. Old live-history behavior remains available.

The shared read snapshot never opens the original database with SQLite or creates
missing runtime directories. Checkpointed ledgers use bounded read-only in-memory
copies; stable main/WAL pairs use private scratch and a read transaction, regenerating
only the copy's shared-memory index. Recheck file identity/size/timestamps around
copying and observation; changed or unsupported evidence fails without retry.
Limits are 128 MiB main and 256 MiB WAL. History reads share the revision workspace
queue (at most eight requests) and bound pages to 256 rows/1 MiB using actual SQL
byte lengths before returning text. Normal cleanup removes scratch; crash-orphaned
OS scratch and platform/resource measurements remain acceptance work.

CLI/MCP expose `history-owners`/`retained-history` and the corresponding underscored
tool names. Recorded views in the IDE show provenance/read time and explicit refresh,
with no polling or mutation/reconciliation controls. History remains reachable when
the owner stops; live views can navigate to recorded runtimes. Recorded pending,
running and unknown outcomes never establish current activity or completion.
No runtime/ledger or application database version changes accompany these reads.
Application 28.11 adds local/SSH `GET/PUT /api/huddle/:profile/definitions/:id/source`
for source-preserving authoring. A read returns `{document, files}` from one capture;
a save takes explicit project/worktree, `expected_digest` and
`edit: {file: 'huddle.json' | 'layout.json', content}`. Structural validation rejects
future/unknown JSON without reserializing text. Both save forms share repository
exclusion, authority/storage admission, digest comparison and final synchronous
source checks. Each publication changes one file; the response observes a new
capture and may fail after the write landed. Clients never retry or substitute a
new digest automatically. Source text is bounded to 256 KiB/file and 4 MiB/128 files;
JSON documents have no BOM, while script BOMs are retained. CLI `source`/`save-source`
and MCP `huddle_source`/`huddle_save_source` verify captured source against metadata
and its digest, and compare a save reply with the submitted text. None needs a
runtime or evaluates code. On supporting local/SSH hosts the IDE's shared editor
transport uses this capture for `huddle.json` and `layout.json`, including ordinary
source tabs. Private format-1 draft baselines retain host/profile/project/worktree/
huddle identity, the digest, and file/contract hashes in IndexedDB and optional
native buffer metadata; they contain no source text. Missing/invalid metadata
keeps the text but requires explicit source review before a guarded save. Window
transfers and arrangements treat differing baselines as differing drafts.

One renderer serialises saves per huddle. Only an acknowledged write that leaves
the next edited file and existing captured dependencies unchanged can advance a
sibling draft's baseline; unrelated reads and same-file writes cannot. Background
reads cannot replace an acknowledged save. Comparison shows changed captured
files/contracts and their current text; both merged Save and Keep mine use the
reviewed digest. Unknown outcomes retain the draft and require review. Typing
during a save remains a persisted dirty draft after the earlier version is saved.
Invalid source permits a raw read and an explicitly reviewed single-file repair
with the compared mtime, never an unconditional fallback. It does not claim a
whole-capture guard for that repair. Older hosts retain ordinary file guards;
a captured draft cannot silently downgrade to that save path. No application,
runtime, ledger or native persistence format bump is needed for this optional
private recovery metadata. Older shells may drop it; the resulting draft requires
review on a supporting renderer.
Application 28.3 adds editable Prompt agent and Review agent templates under
`shared/huddle/templates/`, published by `daemon/huddle/templates/` as local
`nodes/<component>/{node.json,run.ts,prompt.ts}` source. Template creation checks
registered worktree/authority/storage and never overwrites differing files or
starts execution. The IDE adds the local reference to its shared graph draft;
undoing that reference leaves published source intact. Saved local contracts resolve
through existing worktree file queries, including for unsaved graph references.
Worktree and agent settings offer registered project resources and variable bindings;
prompt settings support `{{input}}` and own-property `{{input.field}}` substitution.
Prompt agent returns text; Review agent returns strict `{complete, feedback}` data.
Both expose optional turn-completion event ports. Connection settings can declare
a boolean feedback condition and finite round limit. These templates use existing
live-agent attach/ask admission. Application 28.8 adds the editable Spawn agent
template, with explicit project/worktree/provider/account selectors, interactive or
headless mode, title and prompt substitution. It formats input before creation,
then returns the initial reply and an execution-scoped agent handle. Selectors
reuse ordinary account queries and read-only puddlang context; stale choices stay
visible and activation remains authoritative. Existing Prompt/Review templates
still select existing sessions. Application 28.9 adds Prompt spawned agent and
Review spawned agent templates with retained `agent` inputs, explicit worktrees
and editable prompts. They attach only an execution-owned runtime and verify its
session id before asking; the handle stays immutable across feedback rounds.
Resume/restart and real-provider acceptance remain unfinished. See the [current usage guide](docs/huddle.md).
The client-bundled authoring kit under `shared/huddle/authoring/` supplies structural
JSON Schemas, generated SDK declarations, editable script/trigger/readout examples
and fake integration fixtures. `pudl huddle authoring [asset-path]` lists/reads these
without opening a host connection or writing files; `huddle_authoring` exposes the
same data over an existing MCP connection even when host huddle tools are unavailable.
Exact inventory names select assets, never filesystem paths. Replies label the
bundled client's application version, not a connected host's support. Source/runtime
validation remains authoritative: editor schemas omit nonrepresentable refinements.
`scripts/build-huddle-types.mjs` derives standalone declarations from the actual SDK;
tests check generation drift, type-check templates, capture example graphs and run
mocked adapters through production contract boundaries. No protocol version changes.

The kit's `testing/` assets provide a standalone trusted-code executable fixture
command, generated by `scripts/build-huddle-testing.mjs` from daemon
`huddle/testing/`. Each case captures a local component and uses the production
wrappers, import loader and puddlang client in a fresh bounded child, with ordered
fake fetch and agent responses. It checks selected outputs, emissions, delivery
results, health and checkpoints without a host connection or live graph activation.
Explicit worktree parameters remain required for file/Git/session components.
Node built-ins retain normal OS authority; this is not a sandbox or proof of
provider admission/continuity. Static Validate never invokes it. See
[executable fixtures](docs/huddle/testing.md) for the format and command.

Application 28.32 adds opt-in recorded agent identities to live/retained operation
history. The daemon projects only validated ask targets and spawn/lifecycle
outcomes/targets, retaining explicit worktree and optional runtime identity. The
IDE links the exact session through normal project routing and labels recorded
identity separately from current runtime/conversation state. Opening a link never
dispatches an agent operation. Older clients receive unchanged projections;
new clients request the field only on supporting hosts. No owner/ledger changes.

Application 28.33 exposes the original root trigger event through explicit
`history/input` inspection, shared with CLI/MCP `trigger-input`. The existing
retained reader checks execution/inbox agreement in one bounded snapshot and
validates event placement/runtime against the recorded launch and recovery ancestry.
The public projection contains source/port, event id, timestamps, revision,
execution identity and bounded JSON input, not private scope/cursors/native refs.
The history inspector reads this on expansion; it does not poll, contact sources,
start an owner or replay input. It works after Stop or source deletion without
changing owner, ledger or database formats.

The IDE's **Edit with agent** action under `web/features/huddle/authoring/` uses
ordinary session creation with an explicitly selected current-profile account,
the huddle's exact joined worktree, an initial task/context prompt and permission
bypass disabled. It does not require graph scripted-turn support or launch a
huddle owner. The frontend embeds the canonical `skill/puddle-huddle/SKILL.md` in
that prompt; it neither installs personal skills nor assumes provider discovery.
The account choice has no fallback. Dirty local source/conflicts block authoring
launch, and external edits use ordinary editor observation/conflict handling.
Creation is attempted once per dialog; a failed reply requires inspection of
ordinary sessions before a fresh attempt. Completion/saving never applies source
or arms triggers. The ordinary authoring agent remains independent of the huddle's
owned-agent cleanup policy. Existing session APIs suffice; no protocol change is
introduced. `cli/src/huddle/` now provides read-only list/inspect/validate commands
and matching stdio MCP tools, reusing the selected puddlang connection authority.
They require an explicit project id and absolute host worktree (plus huddle id
for inspect/validate), use inactive source routes, and never evaluate modules,
open placements or require a capable runtime. Validation reports the captured
digest and graph diagnostics, exiting 1 for errors; it does not type-check scripts
or check live execution admission. Root capture/authority failures remain command
errors. Shared tool contracts live in `shared/api/huddle/tools/`. No HTTP/WS or
runtime protocol change is required. Inactive CLI/MCP create/open return the exact
placement without starting an owner. `cli/huddle/execution/` composes the existing
28.2 runtime and lifecycle/history routes plus gated 28.6 readout observation.
CLI commands take `SESSION_ID --request JSON`; MCP arguments are strict
`{session_id, request}` (runtime observation takes only the session id). They
preserve reviewed digests, variables, complete owner targets and caller event ids;
they never refresh a target, infer a worktree, retry or fall back after a failed
mutation. Source commands require explicit project/worktree; runtime commands use
the immutable placement's declared scope. Resume maps to existing `rearm`, retaining
the activation rather than replaying interrupted scripts. History reads one bounded
page. Runtime inspection opts into supported readout/custom-trigger fields; older
hosts retain basic inspection. Tool annotations distinguish observation from effects.
`cli/huddle/placement/` adds `session|archive|unarchive SESSION_ID` and matching
MCP tools taking `{session_id}`. These require 28.2 and verify the selected profile
and huddle kind through the existing scoped runtime route before using ordinary
session routes. Placement UUID, project/profile and worktree are immutable.
Archive shares the sidebar semantics: stop the current owner with its captured
cleanup policy, then hide the placement. It does not target a reviewed runtime
incarnation. Unarchive leaves the huddle stopped and does not restore a missing
worktree or archived project. Failed mutation replies require explicit session/runtime
inspection; no automatic retry or fallback occurs. No HTTP/WS or version change
is introduced. The bundled authoring kit above now supplies schema/type assets.
Application 28.13 adds recorded revision inspection through read-only local/SSH
`POST /api/huddle/:profile/sessions/:sid/revision/retained`. An exact recorded
`owner` and optional `revision`, `expected_digest` and `entry` select the last
recorded activation, an immutable historical source bundle, an exact saved-source
comparison and a file/contract respectively. The response labels `retained-revision`
provenance and read time; last-activation requests return recorded settings, while
explicit historical digests return no activation settings. No live command target
is minted. Private launch/placement validation is shared with retained history;
last-activation reads verify ledger identity, and source reads verify bundle digest
without creating directories or executing modules. Saved comparison uses normal
repository capture and authority rechecks. The existing bounded review workspace
and source/record limits apply. Missing source or a stopped owner does not prevent
retained-only inspection; a supporting daemon is still required. CLI/MCP expose
`retained-revision`/`huddle_retained_revision`; the IDE's History offers Recorded
activation and Execution source through the shared read-only viewer, pinning entry
reads to the returned digest. Recorded inspection does not offer Apply. No runtime,
ledger or database version changes.

Application 28.10 adds exact active revision/source/binding inspection and
saved-source comparison through `POST .../revision` and `POST .../diff` under the
existing local/SSH huddle session scope. Input contains the reviewed owner target;
diff also binds the saved digest. Optional entry selection returns one exact file
or canonical resolved contract; the overview returns change categories, hashes
and byte counts. `huddle/execution/review/` compares data without loading modules.
`runtime/huddle/state/readers/` checks ledger-1 identity/control/activation through
a bounded read-only SQLite transaction; retained-source reads create no directories
or records. One controller review workspace and eight queued/in-progress requests
bound capture concurrency. The existing repository lock surrounds saved capture,
and final owner/authority checks reject lifecycle changes while reading. A missing
project definition still permits retained source inspection on a connected owner.
No runtime/ledger capability or version change is needed.
The IDE's Active revision dialogue shows retained source and resolved bindings.
Apply review includes saved-versus-active files/contracts on supporting hosts and
seeds variables from the actual activation. It retains the reviewed target/digest
through submission. Shared read-only Monaco diff composition under
`web/features/diff/ReadOnlyDiff.tsx` serves history and huddle review, with private
models per mounted viewer and explicit detach/disposal. Old hosts keep their
existing Apply flow. CLI/MCP expose the same revision/diff observations; no read
can save source, arm triggers, replace a failed target or publish a revision.
Huddle views can move through panes, project layouts and native
transfers without creating PTYs or owners. Closing a view is independent of Stop.
Desktop recovery format 4 migrates versions 2/3; `windows.huddles` gates native
opening and working-set admission, preserving hidden project slices on old shells.
Older application readers require a coordinated update for the new tab union.
Application 28.1 adds revision-checked single-file manifest/layout saves under the
repository mutation lock, with bounded staged publication and final source/authority
checks. A stale captured digest returns a conflict; a lost reply requires source
inspection. Save returns diagnostics without activating code. This does not provide
a multi-file transaction or a lock against external editors. The graph UI currently
shares the ordinary editor's mtime-checked file-save path. Huddle tabs hold their
manifest and layout buffers through transfer/arrangement planning and close review; duplicate
source/graph views retain the shared text. Existing agent/terminal creation and
restart controls cannot launch huddles. The shared launcher now has a huddle path
under the existing admission, supervisor and host memory controls. It requires an
installed capable release, validates the retained activation before intent, pins
the complete runtime and rechecks selection/authority before dispatch. Lost
supervisor replies are observed without retry. A newly launched owner is stopped
until an explicit Arm. Exact-owner queues provide Apply/Arm/Run/Interrupt/Stop and
participate in common maintenance pause/drain. Apply/Arm/Run/Interrupt require the
inspected runtime/incarnation and activation/generation, checked inside the queue
before dispatch; stale commands cannot follow a replacement activation. Internal
history reads bind one live owner and validate bounded execution/node/operation
pages. Their ordinal cursors enumerate retained rows, so mutable outcomes require
refreshing earlier pages. Application 28.2 exposes local/SSH placement-scoped
runtime inspection, Start/Apply/Rearm/Run/Interrupt/Stop and bounded history under
`/api/huddle/:profile/sessions/:sid`. Start/Apply capture an inspected saved digest
and explicit variables under the registered repository lock; Start launches one
capable owner and arms it without sending input. Rearm retains the active revision.
All owner commands use reviewed targets, with no automatic retry after lost replies.
Migration 45 adds private host-side huddle-to-agent turn mappings. The internal
`huddle/operations/turns/` adapter shares exact-turn dispatch and busy admission
with puddlang, binding source owner/invocation/activation/request to the exact
agent placement, canonical worktree and native turn. Both caller types allocate
from the same ordered identity space and existing host result allowance. Huddle
reads retain results until an exact private owner receipt confirms durable ledger
storage; acknowledgement permits reclamation without reusing the operation id.
The private owner mailbox under `runtime/huddle/operations/` now accepts script
attach/ask calls against retained session/worktree bindings. Optional huddle
capabilities `operations: 1`/`2` enable bounded operation pages, single-consumption
claims and exact-result settlement. Intent and turn-budget consumption precede
external dispatch; a lost claim reply cannot grant another send. Worker requests
wait through controller loss within their existing cancellation/deadline limits.
Settlement retains the agent outcome/receipt before worker/controller replies;
late results cannot complete interrupted graphs. Pending requests share owner
memory admission; result envelopes must fit the huddle JSON value limit.
Legacy and capability-1 owners remain adoptable. Production dispatch under
`huddle/operations/dispatch/` requires capability 2, which adds explicit unsent
failure reports and unknown-send errors to waiting nodes. It shares the ordinary
puddlang busy gate and observes consumed operations after controller replacement.
Migration 46 retains exact single-consumption cancellation intent. Maintenance and
daemon shutdown drain dispatch while preserving admitted agent turns; interruption
cancels only the original placement/turn. Start/Apply resolve declared session UUIDs
to exact live agents in the same project and node worktree, and recheck bindings
after asynchronous admission. Capability-2 owners can execute these attach/ask
scripts; spawning uses the separate contract described above. Resume/restart
remains unfinished. No ordinary agent IPC changes.
Node worktrees resolve to registered roots in the placement's project and are
rechecked after asynchronous admission. Account/project/provider selectors and
local trigger adapters require their declared capabilities before launch. Custom readouts require a
supporting runtime and captured delivery policy. Missing source blocks new work but
not inspection or Stop. The event host id persists in private `huddle-host.json`
and grants no authority. Public history omits private ledger keys and operation
inputs/targets. Applications 28.12–28.13 add stopped-owner history and recorded
revision inspection above. Active-revision inspection
and comparison are described above.
Remote profile leases and the connector deny these APIs. The local/SSH IDE gates
execution on application 28.2 and the shell's huddle capability. Its action tray
separates saved-source Start/Apply with explicit JSON variables from manual Run
against the active activation. Local definition drafts block source activation;
Run does not save or apply them. Interrupt, retained-activation Resume and Stop
use the inspected target. Per-placement pending/error state is shared across views
in one renderer; commands are never retried or queued for reconnect. After a failed
reply, another mutation requires explicit runtime/history observation. History
shows paged execution outcomes, node inputs/results and operation states from a
connected owner; visible-page polling stops on errors. Source and runtime status
remain separate, including unavailable observation and host-session lifetime.
Migration 44 adds
`huddle_stop_requests(runtime_id, session_id, requested_at)`; consumed Stop is
observed after a lost reply. Existing session kill/archive delegates to huddle Stop
and cannot archive unresolved ownership. Automatic service cleanup retains
interrupted huddle resources. A fenced attempt that never consumed its launch can
retire without inventing an executed result. Role-aware daemon discovery now adopts
both owner kinds under one controller claim. Bounded owner invalidations trigger
inspection and atomic coarse status/cursor projection; idle owners are not polled.
Armed huddles remain `running`, stopped owners project `exited`, and interruption
or failure projects `interrupted`; detailed executing/control state remains private.
Pause/drain covers huddle projection. Clean retirement requires exact final state
and all launch/owner claims; crash loss retains unresolved resources and never
enters ordinary auto-resume/onboarding. Host-update preflight, checkpoints and
adoption/recovery now preserve explicit huddle identity/contracts. Candidate
`DAEMON_RUNTIME_CAPABILITIES.json` declares daemon adoption support separately
from runtime execution metadata, without changing historical host capabilities.
Activation and restart recovery refuse unsupported huddles, including owners
created after the original checkpoint. Fresh adoption verifies huddle state and
settled projection under the new controller without replay. Offline host removal now adopts huddles and rechecks their activation/impact
inside the Stop queue. Shared `runtime/huddle/ownership/` validation gates purge
fencing and release-reference retirement on clean shutdown or never-consumed
intent; unresolved bindings keep their pins. The existing later-boot barrier
still applies and reference retirement retains definitions, revisions and ledger.
Selected-daemon startup checks bounded retained huddle requirements against
explicit daemon support before service mutations and again before dispatch,
without migrating SQLite or replaying owner work. A compatible controller can
start for interrupted owners' inspection; this does not certify recovery. Native
supervision and reboot acceptance remain unfinished. Contracts, bounds, verification and unfinished
work are recorded in [huddle acceptance](docs/acceptance/huddle.md); the complete
design is in the [roadmap](docs/roadmap/huddle.md).
Application 28.17 and optional owner triggerInspection-1 add a read-only trigger
report through IDE/CLI/MCP. It observes existing subscriptions and ledger progress,
including accepted backlog and timer coalescing/skipping, without adding lifecycle
or status detection. Per-source counts cover the exact inspected activation;
global backlog includes older activations. Ready means installed, not external
reachability. Missing source or owner failure does not prevent inspection, and
stale targets cannot follow replacements. Public capability projection is opt-in;
no ledger/database migration or agent runtime protocol change is needed.
Application 28.18 adds explicit same-boot recovery for Linux systemd/cgroup-v2
huddle owners. The owner records its exact kernel containment before project code
starts. Under existing retirement/state claims, recovery requires the recorded
group to be empty or removed on the unchanged boot/hierarchy/namespace. The seed
and replacement recheck the same provenance. No PID absence or marker substitutes,
and recovery never signals unconfirmed processes. Existing copied-ledger recovery
preserves queued work/cursors and never replays historical agent operations.
`after: "owner-crash"` is explicit; omitted mode remains reboot-only. The opt-in
UI offer is metadata, not exit proof. Application 28.19 and automaticRecovery-1
add automatic recovery for armed same-boot interrupted Linux owners through existing
owner-loss reconciliation. One serial paginated coordinator shares reboot placement
checks, excludes Stop/archive/inactive intent, rechecks admission and drains before
launcher maintenance/shutdown. Retained automaticAttempts permits three consecutive
automatic replacements; explicit/reboot recovery or fresh Start resets the budget. Accepted
replacement intent is observation-only after lost replies. Reboot auto-start remains
separate. Application 28.24 adds coalitionRecovery-1 for macOS launchd owners.
The pinned read-only native helper captures the owner's kernel resource coalition
before project execution, verifying its same-user parent and launchd ancestry.
Recovery retains original identity/boot/coalition provenance. Populated scopes
block recovery, including detached descendants. Empty scope permits normal exact
service retirement only, with a fresh precondition under retirement claims; the
kernel must then report reaping before source acquisition, seed copying and new
owner startup proceed. Existing automatic recovery shares this path and budget.
No new status detector or agent lifecycle is introduced. Unsupported native probes,
missing proof and detached host lifetimes retain explicit reboot-only recovery.
Original source WAL files are never modified: normalize the private serialized
snapshot's journal-mode header before opening it in memory. Native macOS 26.5.2
arm64 verifies a real owner crash, surviving detached child, refusal before child
exit, one replacement and preserved queued work. Other platforms/versions, reboot,
provider and packaged acceptance remain open. See `docs/huddle/recovery.md`.

### Puddlang runs

Script execution is separate from placements, native conversations and runtimes.
Migration 024 adds `puddlang_runs` (profile, captured submission/hash, state,
result/error, timestamps) and ordered `puddlang_events`. Profile deletion
cascades these records once runs finish. Runs transition from running to
completed, failed, cancelled or interrupted; startup interrupts running records
without replaying source or turns. Migration 025 adds `sessions.agent_mode`,
defaulting existing placements to interactive. Migration 026 renames the stored
`scripted` value to `headless` while retaining all placement state and history.
Mode persists across resume and runtime placement switches.

`puddlang/` supervises single-file trusted TypeScript in child processes with
validated IPC. Handles resolve current runtime/placement ownership on each call.
Completion/failure retains agents; cancellation/deadlines stop owned agents and
interrupt pending asks on attached agents. Shutdown interrupts programmes;
ordinary session recovery remains independent. Targets must be existing
registered canonical worktree roots in the run's profile. Accounts resolve from
explicit selection, run default, matching profile default or sole logged-in
candidate; unavailable explicit/default choices never fall back.

The runner imports `puddlang`, `zod` and Node built-ins, strips erasable TypeScript
and stores the default export. Host Node 22.21.1+ is required. Source/results are
bounded to 256 KiB; defaults are 50 turns, 8 agents and one hour (caps 1,000, 32,
24 hours). The host permits 16 active runs; each run allows 64 pending/4,096 total
operations. Programmes have host OS authority, not a sandbox. See
[puddlang](docs/puddlang.md) for the full contract.

```
            spawn                     agent prompt detected
 starting ────────► running ◄───────────────────────────► waiting_input
                      │  ▲                                      │
        process exit  │  │ resume                               │ process exit
                      ▼  │                                      ▼
                    exited ◄────────────────────────────── (same as running)
                      │
   daemon boot finds  │       user archives ⇄ unarchives (worktree kept)
   no live PTY  ──► interrupted ─────────────► archived
```

- `starting` covers worktree creation: the daemon fetches per the fetch policy below and creates the worktree (base resolves to `origin/<base>` when it exists, so sessions never branch off a stale local base). Environment setup then happens **inside the agent session** via onboarding (below), guided by the repo's `onboarding_notes`.
- `starting → running` when the agent's PTY produces first output.
- `running ⇄ waiting_input` has two drivers, hook signals first, regexes as the fallback:
  - **Hook signals (authoritative).** At every agent spawn the runtime owner injects `PUDDLE_AGENT_SIGNAL_URL` + `PUDDLE_AGENT_SIGNAL_NONCE` (a per-runtime secret) into the PTY env; agent hook processes inherit that env and report `POST /agent-signal {nonce, state}` — a nonce-gated endpoint deliberately outside `/api` (the hook has no bearer token; the nonce dies with the runtime). Every process the agent starts, its tool commands included, inherits the same env, so the nonce shows only that a signal came from the agent's process tree, never that a hook sent it. The adapter installs the hooks: for claude-code, `Stop` / `Notification(permission_prompt)` / `Notification(idle_prompt`) → `waiting_input`, and `UserPromptSubmit` / `PreToolUse` → `working` (PreToolUse covers resume-after-approval, which fires no UserPromptSubmit) — written additively into the account config dir's `settings.json` beside a tiny helper, inert outside puddle (status behaviour verified against Claude Code 2.1.219; lifecycle payloads against 2.1.238). On Windows hosts the account's V1 dispatchers are Node twins (`puddle-hooks-v1.mjs`, `puddle-claude-hooks-v2.mjs`, the latter inert for a Claude background copy) with the same argv and pinned-helper selection. Claude hooks use Claude's exec form (`command` is the writer's `node.exe`, `args` the dispatcher and helper argv, run with no shell). The Claude status line and Gemini hooks, which have only a shell form, use one string that cmd.exe, Windows PowerShell and Git Bash run alike (bare `/`-separated tokens when every token is plain, else System32 `powershell.exe -EncodedCommand`), so their exit status survives only as zero versus non-zero. A hook signal is accepted even while the row is still `starting`: the first `Stop` can beat Claude's first visible TUI draw. After a session's FIRST status signal, hooks own its status and the regex detector is muted — idle TUI redraws (e.g. a resize on tab open) would otherwise misread as activity with no hook event to restore `waiting_input`. The agent's own lifecycle start counts as that first signal when the interactive launch carried no prompt and the turn control is ready (no turn of its own pending, no input typed since): it sets `waiting_input` (K15, `RuntimeAgent.startedIdle`). That wait follows no work, so it raises no runtime attention and no "Waiting for your input" notification. A status hook that later reports `waiting_input` does, as a turn's end always has. A resumed agent idle at its prompt fires no status hook, and Claude Code 2.1.x's composer never matches the regex, so before K15 a switch or Resume that sent nothing left the session `running` until the owner typed. A launch with a prompt keeps following the screen until `UserPromptSubmit`. Claude Code fires no hook when a permission prompt is answered either: the session shows `waiting_input` from `Notification(permission_prompt)` until the approved tool's turn reaches its next `PreToolUse` or `Stop`. That gap is open: `PostToolUse` fires only when the tool ends, and no other 2.1.303 event marks the answer.
  - **Regex fallback.** Until a signal arrives (agents without hooks, older CLIs), the adapter's `statusPatterns` are matched against the output stream as before (debounced; `waiting_input` only after ~2 s of quiet following a match).
- Daemon boot first discovers and authenticates independent owners, adopts their retained state and protects unresolved ownership from duplicate launches. Confirmed ended owners and legacy daemon-owned `{starting, running, waiting_input}` rows without a live PTY reconcile to `interrupted`; configured auto-resume governs replacement launches. Reconcile also sweeps the filesystem: a worktree directory with no session row is flagged in the UI (never auto-deleted); a session whose worktree is missing is badged "worktree missing" and cannot resume; a live process can still be stopped, and the placement can be archived.
- **Stale-running (advisory, computed on read like `worktree_missing`).** A `running` agent session whose adapter-reported activity (`adapter.sessionActivityAt` — for claude-code, the transcript's mtime via a cached stat) is over an hour old is flagged `stale_running` on the session shape: the TUI may be redrawing, but the agent has recorded no work — probably a wedged process. The UI fades the session's status indicator (dot or glyph) with a "possibly stalled" hint. Advisory only: a very long tool call looks identical, so the daemon **never** kills, downgrades, or otherwise interrupts a session because of it (decision 2026-07-28).
- `exited` / `interrupted` → `running` via resume (adapter `resumeArgs`, same worktree, same config dir). On resume after `interrupted`, the daemon injects a first message — the profile's **restart launch text** (`profileSettings.restartTemplate`; absent → the built-in default _"This session was interrupted (daemon or machine restart). Processes you started are gone; re-verify your environment before continuing."_, empty string → no note), editable in Settings → Sessions (§4 Launch text).
- `archived` ⇄ `exited`: any non-archived session can be archived in one gesture — a live one (`starting`/`running`/`waiting_input`) is killed by the daemon as part of it — and **archiving is a reversible placement hide, not a teardown**. It changes nothing on disk and archives only that placement; duplicate placements of the native conversation remain exited. Catalogue polling never unarchives it. An exact native `/resume` into that placement does: native intent clears `archived`, adopts the live runtime state, and focuses it. **Unarchive** (`POST /api/sessions/:id/unarchive`, → `exited`) brings it back manually: if the worktree is still on disk the session resumes with its history intact; if it was pruned, or its branch was moved or deleted, the session returns visible for its terminal/conversation history only, with resume disabled through the read-time `worktree_missing` flag. Because nothing is destroyed there is no confirmation and no `force`/`delete_branch`; disk and branch cleanup remain explicit Worktrees actions. Archiving a **project** archives all its sessions and refuses while any is `running`/`waiting_input` unless forced.
- Auto-resume on boot is ON by default (`config.json: autoResume: true`; flipped 2026-08-09 — it shipped OFF): a daemon restart resumes interrupted sessions itself, and any that fail to resume surface in the UI for one-click resume. Settings → Host toggles it.

Desktop menus, tab shortcuts, pane overlays and mobile actions share session lifecycle eligibility. Only exited/interrupted sessions with present worktrees and native conversations can resume. Mobile retains a disabled Resume action with the missing-resource reason; live sessions retain Stop regardless of missing-resource flags. Connection and pending-request restrictions remain local to each surface.

### Native conversation lifecycle

New agent launches with no initial prompt remain temporary until the native catalogue
observes saved conversation storage. Live temporary terminals remain selectable across
project switches and reloads. Once ended, an unregistered launch is omitted from session
lists and project counts; its internal placement, worktree ownership and runtime/replay
records remain available for recovery. Initial task/onboarding prompts retain launch
history for diagnostics. Migration 052 preserves all existing history. Native startup
IDs alone do not register history, and registration is permanent once observed, including
when native files subsequently disappear. Catalogue evidence arriving before reference
binding is retained too. Codex requires its rollout to exist; Claude excludes recognised
startup-only bookkeeping while retaining native background jobs; Gemini excludes empty
JSON/JSONL startup records using bounded, cached inspection and keeps the native session
ID. Gemini's chats are only its `session-*.json[l]` files (0.73.0:
`session-<time>-<short id>.jsonl`, a counter before the short id on a collision), whose
full ID is read from the first record only. Emptiness follows Gemini's own resumability
rule, applying its `$set`, `$rewindTo` and `$patch` rows (K22). Its logs, checkpoints and
subagent chats are not conversations. Unknown or oversized records are retained conservatively. OpenCode's persisted
session metadata is sufficient even before a first message.

Placement orchestration stays in `sessions/service.ts`; `sessions/legacy/owner.ts`
owns daemon-hosted PTYs, nonce/conversation indexes, status detection, native
rebinding and exit handling. `sessions/environment.ts` and `identity.ts` own
shared shell preparation and native reference/title/adoption work. Launch backend
selection is fixed at service composition. Controls still follow durable current
ownership; an independent launch failure never falls through to an in-process
spawn. The existing lifecycle mutex, maintenance admission and stores retain
placement consistency across these owners.

A live agent is owned by an internal stable runtime identity, not by the placement currently shown in its URL. That runtime owns the agent PTY, shell PTYs, sidecars, captured environment, port roots, signal nonce, and an `activeSessionId`. A keyed mutex serialises native switches and REST resumes, and the daemon indexes runtimes by conversation so at most one Puddle runtime can own a native conversation.

Adapters report exact top-level `SessionStart`/`SessionEnd` transitions through the nonce route. `/clear`, `/resume`, and `/fork` may switch placement; startup binds initial identity and `/compact` remains the same conversation. Reviews, ephemeral Codex threads, OpenCode children with `parentID`, and other child/subagent sessions are excluded. On a switch the daemon resolves or creates the target conversation placement in the **current project and current canonical worktree**, even when native metadata records another cwd. It preserves the target placement's Puddle title, clears `archived`, adopts the runtime's account, environment, permission and sync state, and transfers branch ownership. It then quiesces output, closes the old log/screen segment, marks the old placement `exited`, rebinds agent and shell PTYs to the target, starts the target segment, and forces a full TUI redraw. In managed Codex 0.172+ sessions, foreground `/fork`, `/new` and `/clear` keep the source runtime, writer, terminal segment, shells, environment and branch ownership. The source app-server creates and releases the destination. Forks inherit history and record the source as parent. Fresh chats have empty model context and no parent. The adapter saves empty managed roots through Codex before they need to resume. The display client reattaches to the source in the same PTY, and the daemon opens the exact child in its own placement and runtime. Attached and temporary Codex side chats stay inside the native UI. Other native creations that switch the foreground conversation retain both conversations: after confirmed placement adoption, the service records one exact source-resume intent and resumes the saved original in an independent runtime through the ordinary admission path, without an injected prompt. Confirmation comes before that intent. When one reconciler refresh leaves the moved runtime pending or disconnected, it waits up to ten seconds for the reconciler's own retries to settle it, observing only, and then rereads the new conversation's owner. It rechecks the original identity and status before dispatch; uncertainty never retries a launch, and a failure leaves the new conversation intact with an explicit notice for the original. Native creations observed during initial owner adoption follow the same path after server composition. Ordinary `/resume` retains switch semantics. Durable events and `session-switched` tell every viewer what happened; only a viewer focused on the source follows automatically. Native creation pins both source and target terminal tabs so preview replacement cannot discard either; only the new conversation becomes focused.

If runtime A switches to conversation B while B already has a live runtime, A is stopped as an expected exit and B is focused instead. A remains visible and exited. When B's placement is in another project, the focused viewer navigates there and uses that project's layout, opening B as a preview only if absent. A REST resume of an already-live conversation returns `409 conversation_live` with structured `existing_session_id` and `existing_project_id`, allowing the same focus behaviour.

Launch is capability-checked. Claude Code and Gemini use additive native hooks; OpenCode installs a Puddle-managed top-level lifecycle plugin; Codex uses a runtime-owned loopback WebSocket proxy between `codex --remote` and `codex app-server`, with the app-server process tree included in port ownership and its bridge ports hidden. Both the remote TUI (`-C`) and app-server process are rooted in the placement's worktree — remote mode delegates workspace creation to the sidecar, so letting that process inherit the owner's home directory silently turns Codex's workspace/footer into `~` and removes its Git branch context even though the PTY itself was spawned correctly. From Codex 0.154.0 a remote TUI refuses any explicit permission override on a resume or fork ("Permission overrides are not supported when resuming a remote task") and leaves the thread's saved permissions to the app-server, so on 0.154+ the bridge strips every override Codex counts (`agents/codex/permissions.ts`) from each remote launch, fresh ones included, since the in-TUI `/resume` picker refuses them too. With skip-permissions effective, the proxy sets `approvalPolicy: "never"` and `sandbox: "danger-full-access"` on each top-level `thread/start`, `thread/resume` and `thread/fork` request, the fields the app-server protocol itself defines. Every resume or fork reply, and a skip-on start reply, is checked against what Puddle shows: skip on needs approvals never with a full-access or external sandbox, and skip off needs neither. A reply that differs is answered to the TUI as an error naming why, and the proxy unsubscribes that thread, so no session starts on it (K25). A session's skip-permissions is fixed when it is created, so the error a skip-off session gets never suggests widening the profile gate or the account opt-in, which could not make that session open the conversation. It says to open the conversation with `/resume` inside a session that has skip-permissions on (that request carries Full Access, and the native switch carries the session's skip-permissions to the placement), or directly in Codex. A fresh `thread/start` with skip off is not checked: it takes the account's own default, as Codex resolves it. Before 0.154.0, or when the version cannot be read, the launch passes the flags and forwards the requests as before. If an adapter's exact channel cannot start, the runtime owner uses its normal direct launch, records `native_sync: 'fallback'`, and adds one restrained terminal warning that in-agent switches will not synchronise. Catalogue discovery continues but never guesses that a runtime changed identity.

### Relaxed isolation: shared branches and directories

**Base branch selection.** An explicit session base branch wins, then the saved repository default. Settings → Projects accepts an empty default (protocol 21.3): resolve the branch currently checked out at `repos.path` under the Git mutation mutex for every new agent or terminal, whether sharing a directory, using a separate directory, or creating a separate branch. Switching branches at the clone therefore changes the next session's default without rewriting the setting or existing placements. Detached HEAD retains the `main` fallback; if that branch does not exist, creation returns the usual `unknown_base` error. An explicit directory to join still wins. The new-session dialogue keeps an automatic base field blank, describes its meaning, and previews the clone's branch without submitting that preview as a fixed branch or directory. Branch hints and project-directory base diffs resolve the same dynamic default. New repositories default to an empty setting, including registration requests that omit it. The new-project dialogue explicitly sends an empty default to hosts supporting protocol 21.3 or newer, including older compatible hosts that would otherwise snapshot HEAD. Non-empty explicit defaults remain fixed. Migration 023 clears all existing repository defaults once (including custom branches), preserving repository ids, other settings, project references and existing session placements. Defaults explicitly set after the migration survive restarts.

Branch-per-session is the default, not a straitjacket. Two **independent** axes on session creation decide where a session lands:

- **`separate_branch`** (default true for agents, false for terminals): a fresh branch — `<branch_prefix><slug>` — checked out in its own new worktree. False works **directly on the base branch** (no new branch; commits land on the shared branch). A `branch` name combined with `separate_branch: false` is rejected (400 `branch_with_shared`).
- **`separate_worktree`** (default true for agents, false for terminals; only meaningful, and only permitted false, when `separate_branch` is false — a new branch always gets its own directory, else 400 `shared_worktree_needs_shared_branch`): whether the session gets its own working directory or shares one. On the base branch, `true` gives each session its **own** directory — a distinct `git worktree add --force` checkout of the base branch, so concurrent agents share the branch (commits interleave) but not the working tree. Turning it off **shares** a directory:
  - `join_worktree: <path>` lands the session in a specific existing worktree of the repo — any entry from `GET /api/repos/:id/worktrees`, validated by realpath against git's own worktree list (400 `unknown_worktree`, `detached_worktree`). This is how a second agent drops into a directory another is already working in.
  - Omitted, it uses the base branch's **default** directory: **the repo's own clone (`repos.path`) when that branch is checked out there** — puddle stays faithful to where the user cloned rather than making a second checkout beside it — otherwise the canonical shared worktree at `worktrees/<repo_id>/branch-<slug>/` (first such session creates it). No worktree is removed on archive (archiving is a reversible hide — §4); worktrees are reclaimed only by an explicit prune in the Worktrees manager (§8).

The shared-directory case is the **default** for both kinds (decision 2026-08-03, reversing the earlier discouraged stance: most sessions want the base branch as-is; separate branch/directory stay one toggle away and `profileSettings.sessionDefaults` re-seeds them per profile). "Use separate directory" is still greyed and forced on whenever "use separate branch" is on, and the shared case still warns that concurrent agents in one directory can and will trample each other's edits, offering a dropdown of directories already on the base branch to join. Only the session that **creates** a worktree receives the onboarding preamble and the `.puddle/onboarding-notes.md` marker-file watch; a session joining an existing directory skips onboarding (the environment already exists, as with resumes and hand-offs) but has its prompt prefixed with a concurrency heads-up — expect the working tree to shift underneath you; avoid disruptive git operations (resets, force-pushes, branch deletion). Archiving never removes a worktree (it is a reversible hide — §4); a base branch is never deleted by puddle (it isn't puddle's), and branch pickers do not badge it as a session branch.

A shared session can use the registered repository's current branch before its first commit (an unborn branch), including in a local-only repository with no remote. Resolve the existing directory before requiring a branch ref; preserve the index and working files, and never create an initial commit implicitly. Creating a separate branch or directory still requires a base ref with a commit.

**Terminal sessions.** A session's `kind` is `agent` (a coding agent driving the worktree) or `terminal` (a plain shell PTY — `$SHELL`, no agent and no account). A terminal is created through the same new-session machinery (`POST /api/sessions {kind:'terminal'}` — no `account_id`), gets a worktree the same way, and appears in the sidebar like any other session, but in **blue** rather than agent amber — a terminal glyph by default, or a detected foreground agent’s brand mark — and with a `terminal` type line rather than an agent/account line wherever full session metadata is shown. It defaults `separate_branch` to **false** (a scratch shell usually wants the branch as-is, not a fresh one); a separate branch is still available. It receives no onboarding preamble, no `.puddle/` marker watch, and no conversation store — there is nothing to onboard or adopt. `account_id`/`agent_type` are null; the permissions gate, migration (§5), and conversation sharing (§S) do not apply. Its PTY runs on the same `agent` term id, so terminal and editor views attach unchanged. Lifecycle is the same state machine: it goes `starting → running` on the shell's first output and `→ exited` when the shell dies; a daemon restart interrupts it like any session, and **resume relaunches a fresh shell in the same worktree** (a shell process cannot be reattached across a restart), keeping it alive from the UI's point of view. Creation accepts an optional worktree-relative `cwd` — the file tree's **Open Terminal in Directory** (§8) — as the initial value. At each subsequent prompt the shell hook reports `PWD`, and the daemon updates the same field, so a resume after a daemon restart returns to the directory the user actually `cd`'d into; extra shell tabs open there too, and the last prompt report wins when several are open. The value stays relative to `worktree_path` so the two cannot drift. A prompt outside the worktree records the safe root fallback rather than an arbitrary absolute path, and a stored directory that has since been deleted likewise falls back to the root instead of making the session unspawnable.

Terminal sessions advertise an optional, transient `detected_agent_type` (protocol 22.1) when a supported agent is recognised in the main `agent` PTY. Each independent terminal runtime takes a bounded asynchronous snapshot of its own main PTY every three seconds. Its monitor caches the verified TTY, reducing steady refreshes to one scoped process scan; every result must still contain the exact root on that TTY. PID/generation changes, missing or moved roots, inspection failure and disposal invalidate the cache. No terminal runtime means no scan. Detection follows foreground process groups and their ancestors on the same TTY, rooted at the exact PTY process, so agent tools retain the outer agent’s mark while background/suspended jobs, extra shell tabs and unrelated terminals cannot claim it. Adapters recognise their executable and known Node/Bun entry points; arbitrary argument mentions, ambiguous pipelines and unavailable inspection retain the terminal glyph. Process arguments stay host-local. Changes invalidate session queries through the existing profile-filtered `sessions-changed` event. Desktop/mobile rails, tab glyphs and tooltips use the hint while retaining terminal-blue status styling and terminal lifecycle/account/conversation semantics. The hint is never stored in SQLite, and clears on agent exit, suspension, inspection failure or PTY shutdown; resumed shells are inspected afresh. This is best-effort local-host detection, not introspection inside SSH, containers or tmux.

**Session shell history.** Every shell tab spawned inside a Puddle session uses one durable history file under that session's private log directory; tabs in the same session share it, while other Puddle sessions, the home terminal, login terminals, and shells outside Puddle do not. The zsh and bash shims establish the private history context **before** sourcing the user's normal rc, so ZLE/Readline widgets, environment managers, and prompt frameworks initialise against the final history rather than having it replaced underneath them. At each prompt they reassert the private `HISTFILE`, then append only that tab's completed commands without rewriting the shared file; this recovers from directory hooks, environment activation, or prompt integrations that repoint history at runtime. Bash also imports sibling-tab appends live, while zsh loads the shared file when a tab or shell starts rather than mutating ZLE's history underneath an active editor. Up/Down recall therefore survives activation, extra tabs, and shell/daemon restarts. An rc that deliberately reads a different history file may add those commands to the in-memory list, but persistent writes remain private. Bash 3.2 retains cwd/history support even though it cannot capture exported env. Unsupported shells receive the session `HISTFILE` as a best effort but have no prompt hook.

Environment setup is not deterministic per repo — whether _this particular worktree_ needs a fresh `.venv`, a symlink to a shared one, or none at all is often the user's call in the moment. So setup is split into **standing rules** and **per-worktree discretion**:

1. **Standing rules — `repos.onboarding_notes`.** A user-authored, freeform text block per repo (editable in the Projects settings tab, which holds per-repository settings), holding whatever the user has decided is always true: "always `pnpm install`", "shared `.venv` lives at `<repo>/.venv`; symlink it unless I say otherwise", "never install playwright browsers", "ask me before touching Docker". Empty is fine — everything is then discretionary.
2. **Every freshly created worktree onboards — and only those.** The daemon prepends an _onboarding preamble_ (the profile's **launch text**, see below) to the agent's first prompt (or delivers it alone when the session was started without a task prompt): read the notes; inspect the codebase for setup requirements (README/CONTRIBUTING, lockfiles, `.tool-versions`, `pyproject.toml`, …); **apply what the notes settle without asking; ask the user about anything the notes leave open** — stating trade-offs where relevant (a symlinked `.venv` saves gigabytes per worktree, but parallel sessions then share mutable dependency state). Execute only what the notes prescribe or the user approves, then proceed to the user's actual task. Sessions that _reuse_ an existing worktree — resumes, and tier-2 hand-offs (§5) — never receive the preamble; their environment already exists, and the resume note or hand-off prompt takes its place. Sessions in a chat project (§11 Chat projects, 28.55) receive neither the preamble nor the concurrency note: their first message goes alone. The launch text is **editable per profile** (Settings → Sessions), with three templates: one for a freshly created worktree — where a `{{rules}}` token is replaced with `repos.onboarding_notes` — one for joining an existing/shared worktree, and one sent when a session is **resumed after a daemon restart or machine reboot**; any may be cleared to send no preamble, defaulting to the built-in text (`profileSettings.onboardingTemplate` / `concurrentTemplate` / `restartTemplate`; absent → default, empty string → intentionally empty).
3. **Rules can be taught through the agent.** If during onboarding the user states a standing rule ("always do X from now on"), the preamble instructs the agent to write the updated notes to `.puddle/onboarding-notes.md` in the worktree; the daemon syncs that file into `repos.onboarding_notes` and confirms with a toast. Syncs are last-writer-wins (several sessions can onboard concurrently), so the daemon logs the previous notes to `events` and the toast links the change — an unwanted overwrite is one click to inspect and revert. The notes remain user-owned prose — the agent records decisions, it doesn't invent policy. (`.puddle/` is git-excluded, never committed.)
4. **Placements keep Puddle names; conversations keep native names.** A session's display name is `title ?? agent_title ?? <id-prefix>`. `title` is the placement's user override (`PATCH /api/sessions/:id`), so the same native conversation may be labelled differently in different projects. `agent_title` is the joined `agent_conversations.native_title` — for Claude Code, the transcript's `agent-name`/`ai-title`; for Codex, `threads.name`. Adapter point refreshes still run on status/exit/OSC cues and periodically, while catalogue scans catch changes in inactive conversations without reading transcript bodies. An empty UI title clears only the Puddle override. Native-title refreshes broadcast `renamed` for the live placement and catalogue scans broadcast `sessions-changed` for every affected project; user overrides continue to win. The git branch is fixed at placement creation and never renamed by either title path.

Notes are **repo-global, shared by all profiles** — like the repo itself on a trusted box. Genuinely personal preferences are expressed in the moment (per-worktree answers); if that proves noisy in practice, a per-profile notes addendum is a natural later extension, deliberately not in v1.

The prescriptiveness of the notes is the automation dial: exhaustive notes make onboarding near-silent (the agent just executes and gets on with the task); sparse notes mean a question or two per worktree — which is exactly right when the answer genuinely varies per worktree. Onboarding runs under the session's normal permission rules — the gate (§11) is not bypassed for setup.

### Captured session environment

`export FOO=bar` typed in a session terminal — or exported by a `source`d script, `nvm use`, `.venv/bin/activate` — persists for the session: it is re-injected into every future PTY spawn on that session (new shell tabs, agent restarts and resumes, respawns after a daemon restart). Scope is strictly per-session; the `home` stream and `login-*` PTYs have no session row and are excluded.

- **Capture** is part of the injected session-shell prompt hook, since a parent process cannot read a child shell's exports. Session shells spawn with a shim — zsh via a `ZDOTDIR` shim directory whose zdot files chain to the user's real ones then register a `precmd` hook (the user's ZDOTDIR view is restored after rc, so `exec zsh`, nested shells, and children never see the shim); bash via `--rcfile` (sources `~/.bashrc`, then prepends to `PROMPT_COMMAND`). At each prompt, when capture is enabled, the hook diffs the shell's exported env against an in-memory baseline seeded **after** the user's rc ran — so rc-set exports and re-injected captured vars are baseline, not deltas (no feedback loop) — and reports changes. Because it diffs the _result_, `source`, `eval`, and tool shims are all captured. Unsupported shells (fish, …) and bash < 4 (macOS `/bin/bash` 3.2 lacks associative arrays) have no env capture; injection still applies, while bash retains the hook's cwd/history duties. Independent runtimes pin their hook scripts under `~/.puddle/runtimes/<runtime-id>/shell-hooks/` before dispatch; later daemon builds never regenerate that tree (0600 files, 0700 dirs). Daemon-owned terminals retain the shared `~/.puddle/shell-hooks/` directory. On a Windows host the session shell is PowerShell 7 (on `Path` or the Microsoft Store's), else Windows PowerShell 5.1, and the only hook written or pinned is `shell-hooks\powershell\hook.ps1`, dot-sourced after the user's profile with `-NoLogo -NoExit -Command`. It emits the same OSC 7733 reports, isolates history through PSReadLine's `HistorySavePath`, and filters a separate case-insensitive denylist (the POSIX names plus Windows identity, logon, Windows Terminal `WT_*` and PowerShell variables). A pinned Windows tree must hold exactly that file. A PowerShell in ConstrainedLanguage mode is refused (`spawn_failed`) before launch. A Windows command terminal (a code run) starts an inline Node wrapper on the daemon's `node.exe` that prints the command, runs it, prints `[Process exited with status N]` and hands over to that PowerShell; a constrained host or a command cmd.exe cannot carry is refused before its session row exists. Stored terminal `cwd` values are `/`-separated on every host. Capture is best-effort: an export with no subsequent prompt (`export X=1 && exit`) is missed, and a plugin that wholesale-resets the prompt hook arrays disables it silently.
- **Transport** is OSC 7733, a puddle-internal terminal side-channel: one `ESC ] 7733 ; set ; b64(name) ; b64(value) BEL|ST` (or `unset ; b64(name)`) sequence per changed var, plus `cwd ; b64(absolute-path)` when `PWD` changes — base64 so newlines and quoting survive byte-exact. The runtime owner parses and **strips** these at its PTY-output choke point, before the log append and any broadcast, so private payloads never reach terminal recordings, replay, or viewers.
- **Persistence and merge**: owners retain private observations and send ordered journal events to the daemon, which commits `sessions.session_env` before acknowledgement (SQLite is the application source of truth). Merge is per-variable in arrival order — last write wins across a session's terminals (two shells in different dirs under direnv will ping-pong; accepted). `unset` removes a captured name only; there are no tombstones over daemon-baseline env, so a var the daemon itself provides cannot be persistently unset. Caps: 32 KiB per value, 128 vars per session — overflow is dropped with a one-time `[puddle]` note in the reporting terminal. A denylist (`PWD`, `HISTFILE`, `SHLVL`, prompt machinery, identity vars, `ZDOTDIR`, the `PUDDLE_*` prefix, …) is filtered in the hook and re-checked by the runtime owner; `PATH` is deliberately capturable (venv/nvm is the headline use case). Archive does **not** clear the map (unarchive + resume restores the working environment); `DELETE /api/sessions/:id/env` is the manual purge.
- **Injection order** at spawn is `process.env` → captured vars → adapter/hook-control env, so adapter env (e.g. `CLAUDE_CONFIG_DIR`) always wins. Captured env reaches agent PTYs as well as shells.
- **Gate**: the per-profile `captureSessionEnv` setting (default **on**, Settings → Sessions). Off makes env capture dormant — no env reports, deltas ignored, no re-injection — with the stored map kept for re-enabling. The session-shell shim remains for cwd tracking and isolated history.
- **Secrets posture**: values live in private runtime launch/journal records and `~/.puddle/puddle.db`, inside the 0700 puddle home — the same trust domain as the daemon token. There is no at-rest encryption by design: a co-located key adds nothing, and headless daemons have no keychain. Typing `export FOO=secret` lands in the session's private shell-history file in plaintext; the OSC strip keeps values out of terminal logs. The authenticated API returns each captured value to the frontend (optional `value` since protocol 16.2); clicking a name copies its value without displaying it. This adds no privilege to a frontend that can already send `echo "$NAME"` to the session PTY and read the result, while keeping passive display and logs value-free. A worktree process can forge OSC 7733 and poison a future spawn's env — but it already runs arbitrary code as the user, so no privilege boundary is crossed.

### Fetch policy

Base-branch freshness is treated as ambient hygiene, not a user chore. The daemon runs `git fetch` (fetch only — worktrees and local branches are never mutated):

- **on session creation** (before branching, as above),
- **on project open** (any client loading `/project/:id`),
- **periodically** in the background — `config.json: fetchIntervalMinutes`, default 15 — for every repo with at least one non-archived session.

All fetches use the OS user's normal git credentials, are serialised through the per-repo mutex, and update `repos.last_fetched_at`. Per-repo opt-out (`fetch_enabled = 0` — disables create-time, open-time, and periodic fetching alike) exists for air-gapped boxes. For repos with no remote, fetching and freshness indicators degrade silently (ahead/behind is computed against the local base). Otherwise the UI shows each session's ahead/behind counts against `origin/<base>` and a subtle "base moved" indicator when the base branch has advanced since the session branched — surfacing drift early instead of at merge time. Fetch failures (offline, auth) are logged and shown as a muted repo badge; they never block session creation.

## 5. Agent adapters

The core is agent-agnostic. Each agent owns a folder in `packages/daemon/src/agents/<id>/`, with `index.ts` implementing the adapter and neighbouring modules for native integrations, storage and control implementing:

```ts
export interface SessionRefContext {
  sessionId: string; // puddle session id
  worktreePath: string;
  createdAt: string; // immutable sessions.created_at anchor
  nativeCreatedAt?: string; // catalogue's native creation time, when known
  excludeRefs?: ReadonlySet<string>; // refs proven to belong elsewhere
  priorRefs?: ReadonlySet<string>; // the launch's own pre-spawn snapshot, when recorded (K23)
}

type StorageLookup<T> = T | Promise<T>; // account-wide reads may yield

interface NativeConversation {
  ref: string;
  cwd: string;
  title: string | null;
  parentRef: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AgentAdapter {
  id: string; // 'claude-code', 'codex', 'opencode', 'gemini-cli', 'antigravity'
  displayName: string;
  binary: string; // executable name to resolve on PATH
  matchesProcess?(command: string): boolean; // advisory foreground-agent icon detection
  scriptedTurns?: boolean; // adapter support; runtime/version checked separately
  capabilities: {
    resume: boolean; // can restore a conversation
    presetSessionId: boolean; // id can be chosen at launch
    skipPermissions: boolean; // has a yolo/skip-prompts mode
    migratableSessions: boolean; // conversation state can move between accounts (same agent)
  };
  env(account: AccountRow): Record<string, string>; // config-dir isolation
  // K22: inherited variables taken out of the agent's own PTY (and its login
  // PTY) after every layer, every Windows spelling: keys or switches that would
  // sign it in past its account. Disjoint from env()'s keys; extra shells keep them.
  // A name ending in `*` takes out every variable with that prefix (K23), compared
  // case-insensitively on Windows and exactly on POSIX.
  // The owner applies them, so a non-empty list needs a release with accountEnv: 1.
  unsetEnv?: readonly string[];
  launchArgs(opts: LaunchOpts): string[]; // fresh session
  resumeArgs(ref: string, opts: LaunchOpts): string[]; // restore session
  // K25: why a resume of a saved conversation that would turn skip-permissions
  // off cannot put the prompts back, or null when it can. Asked only for that
  // downgrade, before anything is stopped or written. A refusal is 409
  // skip_downgrade_unsupported with this text (§11). Codex 0.154+ refuses.
  promptsRestoreRefusal?(account: Pick<AccountRow, 'config_dir'>): Promise<string | null>;
  loginArgs(): string[]; // interactive login flow
  // Guidance the login dialogue shows verbatim (13.1) — for a flow that is not
  // self-evidently finishable. claude-code, codex, and gemini-cli all run
  // their FULL TUI so the agent's own first-run sign-in screen renders in the
  // PTY (claude's method picker; codex's — its `login` subcommand only opens
  // a browser + localhost callback on the daemon host, an empty panel from a
  // remote frontend; gemini has no auth subcommand at all), then must be
  // exited by hand — which the hint says. opencode keeps `auth login`, an
  // interactive picker that exits cleanly on its own. A clean exit is
  // VERIFIED via checkLoggedIn where one exists, never assumed, since
  // quitting a TUI without signing in also exits 0.
  loginHint?: string;
  // K22: the login terminal runs in this empty folder inside the account's
  // config dir (checked as Puddle's, created 0700, a single segment, refused
  // when something else is there), not Puddle's home. `env` is added to the
  // login terminal alone (Gemini trusts that folder); never to a session.
  // Gemini CLI, Antigravity and (K25) Codex set it.
  loginFolder?: { name: string; env?: Record<string, string> };
  // K21 (28.73): files a finished sign-in writes. The login watch compares
  // their size, mtime and inode only, and runs checkLoggedIn after a change.
  loginEvidence?(account: Pick<AccountRow, 'config_dir'>): readonly string[];
  // K23 review: checkLoggedIn reads the OS credential store, which may prompt
  // on a Linux or macOS desktop, so the boot sweep and Settings' background
  // re-check skip the adapter there (Windows checks as before).
  loginCheckKeyring?: true;
  // 'presence': checkLoggedIn sees only that credential files exist. Such a
  // flag is set only by a watched login whose loginScreen says signed_in.
  // Boot, Settings' re-check, import, launch and parity checks never set it.
  loginCheck?: 'presence';
  // The login terminal's visible screen → 'signed_in' | 'refused' | 'pending'.
  // In memory for the call only, never logged, stored or sent.
  loginScreen?(screen: string): LoginVerdict;
  // Minted-id adapters snapshot every ref already present in the cwd before
  // launch; the core serialises snapshot → spawn → resolve per account/cwd.
  existingSessionRefs?(worktree: string, account: AccountRow): StorageLookup<ReadonlySet<string>>;
  // K23: the ids a Resume may count as this folder's candidates when that is
  // narrower than the launch snapshot (Antigravity drops the ids its workspace
  // cache names only for another folder). Absent: recovery counts the snapshot.
  resumeCandidates?(worktree: string, account: AccountRow): StorageLookup<ReadonlySet<string>>;
  // K23 review: no lifecycle channel names the conversation, so the core
  // captures it from the launch snapshot on the independent backend (§2,
  // "Providers that mint ids") and refuses a ref an unresolved sibling could own.
  refsBySnapshot?: true;
  // Returns the agent-native session ref. Either echoes the preset id, or
  // discovers a post-launch ref that was absent from the snapshot.
  resolveSessionRef(
    opts: LaunchOpts,
    account: AccountRow,
    excludeRefs?: ReadonlySet<string>,
  ): Promise<string>;
  // Creation-time recovery for a missing, duplicated, or mismatched stored ref.
  discoverSessionRef?(
    worktree: string,
    account: AccountRow,
    context?: SessionRefContext,
  ): StorageLookup<string | null>;
  // K22: why the agent cannot resume `ref`, only when certain. 'empty': a saved
  // conversation holds the id but nothing to resume, and the id is taken
  // (Gemini: a never-prompted chat), so the interactive Resume launches with a
  // new LaunchOpts.nativeSessionId. 'absent': nothing saved holds the id, which
  // the agent takes again, so the Resume launches fresh under the stored ref.
  unstartedConversation?(
    ref: string,
    worktree: string,
    account: AccountRow,
  ): Promise<'empty' | 'absent' | null>;
  sessionRefMatches?(
    ref: string,
    context: SessionRefContext,
    account: AccountRow,
  ): StorageLookup<boolean>;
  // Legacy point lookup used by live title/activity refresh paths. Public
  // agent_title is stored once on agent_conversations and joined to placements.
  sessionTitle?(ref: string, account: AccountRow): string | null;
  conversationDiscovery?: {
    watchRoots(account: AccountRow): string[];
    discover(account: AccountRow): Promise<NativeConversation[]>;
  };
  lifecycleSignals?: boolean;
  checkLifecycleSupport?(account: AccountRow): Promise<boolean>;
  prepareLifecycleLaunch?(context: LifecycleLaunchContext): Promise<LifecycleLaunchResource>;
  // Move a conversation's on-disk state from one account's config dir to another's
  // (same agent type). Only called when capabilities.migratableSessions.
  migrateSession?(ref: string, from: AccountRow, to: AccountRow, worktree: string): Promise<void>;
  // Configured stdio MCP servers (command and arguments only) the migration preflight
  // marks as `mcp`, since they restart on the other account (§5, 28.42).
  mcpServerCommands?(
    account: AccountRow,
    worktree: string,
  ): Promise<{ command: string; args: string[] }[]>;
  // The account's own subscription login, ignoring API credentials in the daemon's
  // environment (§5 Profile parity, 28.44). Never used to refuse a launch. Throws when the
  // check could not run or its answer could not be read, so callers report a failed check.
  checkSubscriptionLogin?(account: AccountRow): Promise<boolean>;
  // Effective transcript retention in days, read without writing; null when unreadable.
  transcriptRetentionDays?(account: AccountRow): number | null;
  // Connector names listed on request, and where the owner manages them.
  connectors?: { manageUrl: string; list(account: AccountRow): Promise<string[] | null> };
  // Render the conversation as readable text (for cross-agent hand-off). Falls back
  // to the puddle PTY log tail when the agent's native format can't be parsed.
  exportTranscript?(ref: string, account: AccountRow, worktree: string): Promise<string>;
  statusPatterns: {
    waitingInput: RegExp[];
    busy?: RegExp[];
    limitReached?: RegExp[]; // usage-limit text in the PTY output
    limitFailure?: RegExp[]; // usage-limit errors in a native turn_failed signal
  };
}
```

`statusPatterns` are matched against the output stream **after stripping ANSI escape sequences** — agent TUIs colour their prompts, and regexes written against clean text silently never match raw PTY bytes. They are the FALLBACK status driver: an adapter that can install agent hooks (claude-code — `claude-code/hooks.ts`) gets authoritative hook signals via `POST /agent-signal` instead, and the regexes only drive status until the session's first signal (§4).

Capability notes per adapter (**verify every flag against the installed version during Phase 1/7 — agent CLIs change fast; encode findings in the adapter, never in core**):

- **claude-code**: isolation via `CLAUDE_CONFIG_DIR`; supports `--session-id <uuid>` at launch (→ `presetSessionId: true`) and `claude --resume <uuid>`; skip mode `--dangerously-skip-permissions`; conversations stored as JSONL under `<config_dir>/projects/<escaped-cwd>/<uuid>.jsonl`. Additive `SessionStart`/`SessionEnd` hooks report startup/resume/clear/fork/compact identity (lifecycle payloads verified against 2.1.238) alongside the existing status hooks.
- **codex** (flags, storage, and app-server lifecycle re-verified against codex-cli 0.147.0; live idle signature against 0.146.0): isolation via `CODEX_HOME` alone, which relocates config, sessions and credentials together. Conversation state is split: rollouts live at `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`, while `$CODEX_HOME/state_<n>.sqlite` indexes the same threads. The first rollout `session_meta` carries the session `id`, `cwd`, creation timestamp, and (for child agents) `parent_thread_id`; the SQLite row carries the id/cwd/time sooner, before a large rollout header is necessarily readable. Resume `codex resume <id> [prompt]` (or `--last`); bypass `--dangerously-bypass-approvals-and-sandbox` — **`--yolo` does not exist in 0.147.0** despite older published docs (0.177.4 adds it as an alias). From 0.154.0 a lifecycle-bridged launch carries no permission override and the thread's permissions are set and checked on the app-server request (§4, K25, source read at 0.147.0, 0.153.4, 0.154.0 and 0.177.4). The `--no-daemon` fallback is the embedded app-server, which accepts the flag, so it keeps it. Headless `codex exec resume` has no remote refusal: the bypass flag is one of exec's global arguments and is sent as approvals never with full access, and without it exec resume at 0.177.4 sends no approval or sandbox, so the thread keeps the settings it saved (through 0.154.0 it sent the account's own sandbox). A skip-off resume of a saved conversation that ran without prompts is refused for every mode by the §11 check. `codex login status` exits non-zero when logged out, so the exit code alone drives `checkLoggedIn`. Session ids are not presettable, so `presetSessionId: false` and `agent_session_ref !== sessions.id` — the first adapter where those diverge. Before launch puddle snapshots the account/cwd's existing top-level refs, then reads the state index first for a new one while excluding that snapshot; child threads are never eligible. A missing, incompatible, or stale index falls back to an asynchronous rollout index that reads only each file's bounded `session_meta` header and caches unchanged metadata — it never synchronously loads whole transcripts. This snapshot → spawn → capture sequence stays serialised per account/cwd, but yields a full event-loop turn and runs behind the session-create response: the browser can attach immediately without native-ref discovery blocking any API or PTY. Concurrent late-capture ticks share one lookup. An unresolved placeholder is never stored; status changes and the periodic title refresh retry the same creation-time-safe discovery. On resume, a ref must be the unique closest match to the Puddle session's cwd and native conversation creation time when catalogued, falling back to the immutable placement creation time for legacy rows; this prevents a real but unrelated rollout from hijacking the row without rejecting a conversation merely because its placement was materialised later. The v0.0.56 bridge briefly wrote exact refs under the daemon cwd; when a normal cwd lookup finds nothing, resume compatibility accepts only the unique account-wide top-level ref born in the same creation window, retaining the concurrent-launch ambiguity guard. The UUID remains stable when Codex renames a thread: catalogue discovery re-reads `threads.name` as the native title without rewriting the ref. Exact switching comes from successful top-level `thread/start`, `thread/resume`, and non-ephemeral `thread/fork` JSON-RPC responses through the app-server bridge. Both sides of that bridge are explicitly rooted at the Puddle worktree (`-C` on the remote TUI and `cwd` on app-server), rather than relying on the daemon process's directory. Its live idle composer renders as `› … <model> · <directory>` after ANSI stripping; that observed signature, not the absent `? for shortcuts` string found in the binary, remains the fallback for `waiting_input`. Native app-server `turn/started` and `turn/completed` notifications (schema checked against 0.157.1) drive the exact active conversation’s status when available, serialised after its placement binding; side threads are ignored. The login terminal runs in the account's private `puddle-login` folder (K22's `loginFolder`, K25), never Puddle's home, so a folder-trust choice Codex records during sign-in names that empty folder. On Windows Codex 0.177.4 shows its sandbox setup prompt at a startup where a folder-trust decision was made (`tui/src/lib.rs`, `should_prompt_windows_sandbox_nux_at_startup`), so it can appear right after a first sign-in: Set up default sandbox (needs Administrator), Use non-admin sandbox, or Quit, and Quit finishes the sign-in. Puddle never answers it and never runs `codex sandbox setup`. The Windows login hint alone names it.
- **opencode** (verified against opencode 1.18.10): isolation needs **all four XDG roots** — `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME` — because `auth.json` and the session store live under the DATA root, not the config one. `OPENCODE_CONFIG_DIR` relocates _nothing_ (verified with `opencode debug paths`) and is useless for account isolation. Resume `--session <ses_id>`; skip mode is `--auto`, so `skipPermissions: true`. Like Codex, OpenCode mints ids, so launch captures a ref absent from the pre-launch account/cwd snapshot and resume validates/re-recovers it from the stored creation time. Its SQLite catalogue reads metadata in yielding pages with zero lock wait, supports V1 and V2 tables, and retains V2 fork ancestry; unavailable or incomplete reads never confirm deletion. Legacy JSON discovery remains asynchronous, caches files by size and modification time, and coalesces concurrent polls. A Puddle-managed plugin reports only top-level session lifecycle/status events and ignores events whose session has `parentID`. `opencode export <id>` yields the transcript. Its sign-in check never opens `auth.json` (K21). A regular file larger than an empty store means a stored provider, with no process started. Otherwise OpenCode's own `opencode auth list` decides from its closing counts (`N credentials`, `N environment variable(s)`): any count above 0 is a provider, so a provider set only in the daemon's environment counts too (K21 review). An output with no count lines counts any line beyond its headings, as through 0.5.13, and a list that does not answer rejects. That output shape was not checked against a live CLI. Caveat: redirecting `XDG_CONFIG_HOME` also hides an XDG-located global gitignore from git commands the agent runs; identity is unaffected (`~/.gitconfig` is HOME-based).
- **gemini-cli** (verified against @google/gemini-cli 0.53.1; 0.73.0 read in its bundle, K22): isolation via **`GEMINI_CLI_HOME`**, which the CLI checks before `os.homedir()`; state lands at `<config_dir>/.gemini/`. `GEMINI_FORCE_FILE_STORAGE=true` keeps an API key in the account's encrypted `.gemini/gemini-credentials.json` instead of the OS keychain, where every account on the machine would share one entry. `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE` is never set. `unsetEnv` takes inherited `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_ACCESS_TOKEN`, `GOOGLE_GENAI_USE_GCA`, `GOOGLE_GENAI_USE_VERTEXAI`, `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE`, `CI`, `GITHUB_ACTIONS` and the nested-session flags out of the agent: each would win over the account's stored sign-in or stop the TUI. They are removed rather than emptied. Gemini's `.env` loading fills only absent variables, so removal is what lets the account's own `.gemini/.env` or `.env`, a sign-in the presence check counts, supply a key: an empty value would block it. Project and location variables stay. The owner applies `env()` and `unsetEnv`, so a Gemini launch needs a runtime release that declares `accountEnv: 1` (§5, "Selected release, not live owner"). That `.env` lookup walks up from the working folder, the real home included, before it reaches the account, and is not blocked: removal also lets a key in a `.env` or trusted `.gemini/.env` there reach every account working below it, which an empty value would block too. Removal is a recorded decision the owner can overrule (`docs/acceptance/integration.md`, K22). Puddle neither reads nor writes those files. The widely cited `GEMINI_CONFIG_DIR` is ignored and would leave the CLI writing into the user's real `~/.gemini`, breaching §2. `--session-id <uuid>` presets the id (`presetSessionId: true`); resume `--resume <ref>`; skip mode `--approval-mode yolo`. `--prompt` is headless and exits, so an initial prompt must use `--prompt-interactive`. It has **no `auth` subcommand**, so login is a bare launch into the first-run picker, run in `<config_dir>/puddle-login`, an empty folder Puddle makes, with `GEMINI_CLI_TRUST_WORKSPACE=true` for the login alone: sessions never get it, so Gemini still asks before trusting a user's project. In a folder it does not trust, 0.73.0 loads no hooks from settings, Puddle's included, and exits on a headless run. So for 0.73.0 and later (`agents/gemini-cli/trust.ts`) the launch first reads the trust Gemini would apply (its trust variables, `security.folderTrust.enabled` from the system defaults, account and system settings, then the account's `trustedFolders.json`, longest real-path rule winning), erring towards untrusted. An interactive launch in a folder not yet trusted runs with `native_sync: fallback` and programme asks refused, and the next launch reads the trust again. A headless launch there is refused with an `AgentLaunchError` before its first turn. Older versions keep their earlier behaviour. Personal Google sign-in for Gemini CLI has ended (Google moved it to Antigravity), and the login hint names what still works: an API key, a Code Assist licence and Vertex AI. With `GOOGLE_APPLICATION_CREDENTIALS` taken out, Vertex AI signs in through the host's gcloud application-default credentials, which Gemini's auth library reads from `HOME` or `APPDATA`, not the account, so every Vertex AI account on a host shares them. The hint says so, and says a first sign-in closes the window by itself while a re-login of a signed-in account ends with `/quit`, since the login watch cannot tell a new sign-in from the old one. The sign-in check is presence-only (`loginCheck: 'presence'`), since Google writes `google_accounts.json` before its browser step and `oauth_creds.json` even when it then refuses the client: `checkLoggedIn` sees `.gemini/oauth_creds.json`, `.gemini/gemini-credentials.json`, `.gemini/.env` or the account's `.env` by `lstat` alone, never their content, or Vertex AI chosen in settings with the project and location Gemini requires in the daemon's environment. A chosen method or `google_accounts.json` alone never counts. `loginEvidence` lists those files and `settings.json`, and `loginScreen` says `refused` on the client refusal or an auth dialog error, `signed_in` on the composer, which Gemini draws only with no auth, trust or restart dialog open, and `pending` otherwise. A banner naming Antigravity and an MCP server's failed authentication are neither. Additive `SessionStart`/`SessionEnd` hooks report native identity without replacing user hooks. `--resume` takes a full UUID in 0.73.0 (read in the bundle), but only for a chat with resumable content, and `--session-id` refuses an id any chat file already holds, so a chat that was never prompted can neither resume nor start again under its id. `unstartedConversation` says `empty` only when every `session-*-<first 8>` file of the ref was read whole, holds that full id in its first record and has no content. It says `absent` when the worktree's project is in `projects.json`, every chats folder of it could be listed or does not exist, and no chat file of the ref names the full id in a first record Puddle can read: a launch that failed or was quit before Gemini saved its chat, or a deleted chat. `--resume` then finds nothing, while `--session-id` takes the id again, since Gemini's `sessionExists` compares the full id. An interactive Resume of such a placement (auto-resume included) then keeps the placement and starts a fresh conversation, under a new UUID for `empty` and under the stored ref for `absent`: it checks the selected runtime declares `freshRefs: 1` before any write, launches with `LaunchOpts.nativeSessionId` and that `initial_ref`, passes the launcher the stored ref as `replacesRef`, and, once every check that can refuse has passed, just before intent (or the legacy spawn), checks the stored ref again before a kept continue message is taken, so a refusal there keeps the message, then points the placement at the fresh conversation and records `session_ref_restarted` `{ref, previous_ref, reason}`, with reason `unstarted` for a new ref and `absent` for the same one. An `absent` start also raises a warning notice, "Started a new conversation", since a deleted chat cannot be told from one never saved. No interruption note or earlier prompt is sent as the fresh chat's first prompt. So a launch that fails after the new ref was written leaves a placement the next Resume starts again, and a placement made before K22 whose agent never saved a chat starts again too. Such a chat reads as missing in the catalogue, which lists neither an empty chat nor one never saved, so these cases resume despite `conversation_missing`. Headless sessions and an exact ref are never restarted. Foreground recognition accepts both package entry points, 0.53.1's `dist/index.js` and 0.73.0's `bundle/gemini.js`.
- **antigravity** (Antigravity CLI, `agy`, verified against 1.5.30 on Windows on 2026-12-13 by running `--version`, `--help`, `login --help` and `login --status` against an empty scratch home. The rest was read in Google's docs and changelog, the docs bundled in the binary and its strings. No signed-in session has run, K23): Antigravity keeps every file under the user's home, found from `USERPROFILE` alone on Windows (observed: `HOME` was ignored, and nothing went to `APPDATA` or `LOCALAPPDATA`) and from `HOME` elsewhere. Each account gets a Puddle-made home, `<config_dir>/home` (mode 0700 on POSIX, created with the account and again at boot, a link in its place refused), and `env()` moves that one variable there, so the real `~/.gemini` and `~/.agents` are never read or written. Windows keeps `HOME` for Git for Windows, which reads it first, and when `HOME` is unset pins it to where Git would have looked before the move (`HOMEDRIVE`+`HOMEPATH` when that is a folder, else the previous `USERPROFILE`). POSIX moves `HOME` and sets `GIT_CONFIG_GLOBAL` to the owner's first existing global git config (`~/.gitconfig`, else the XDG file), by path, never opening it and never over an inherited value. Git then reads that one file, so when both exist the XDG one is not read. SSH keys stay the owner's (observed on 2026-12-13 with `ssh -G` and a scratch home, K23 review): OpenSSH 9.6p1 on Linux ignores `HOME`, and Windows OpenSSH 9.5p2 ignores `HOME` and `USERPROFILE`, both taking the home from the system, while Git for Windows' own ssh (OpenSSH 10.0p2) follows `HOME`, which Windows keeps or pins to the owner's. macOS was not run. The agent's own tools see the moved home too, so one that keeps its state there (rustup, Go's module cache or npm's user config on POSIX, or on Windows a tool that reads `USERPROFILE`) starts empty inside the agent, and an inherited `XDG_*` variable on POSIX passes through unchanged. `AGY_CLI_DISABLE_AUTO_UPDATE=true` stops the CLI replacing itself mid-session, a decision the owner can overrule. `unsetEnv` takes out `GEMINI_API_KEY`, `AGY_ADC_AUTH` (a gcloud sign-in), the Google credential variables Gemini CLI's adapter removes, the `ANTIGRAVITY_*` variables Antigravity hands its own hooks and sidecars, and every `CLAUDE*` and `ANTHROPIC*` variable (a trailing `*` names a prefix). `AGY_ACCOUNT`, which picks a provider plugin's account, stays. The sign-in lives in the OS credential store, shared with the Antigravity app and IDE whatever the home says (research, not seen live), so the adapter declares `singleAccountPerHost` (`single_account`, below): at most one Antigravity account on a host, never a switch or "Continue on…" target. Login is `agy login --no-browser` in `<config_dir>/puddle-login`: nothing opens on the host, the owner opens the printed address himself and pastes the code into the terminal, and Puddle never types it. `checkLoggedIn` runs `agy login --status` with the account's environment (5 seconds on POSIX, 10 on Windows, hidden window): exit 0 is signed in, exit 1 is not, and any other exit, a timeout, a missing `agy` or one older than 1.5.28 (checked first by `agy --version`, which prints the bare version) is unknown, so callers keep what they knew. The version probe tells three answers apart: supported, older (the check's error names the installed version and says to run `agy update`) and unreadable (missing, failed, too slow or unparsable, which says the version could not be read and is never called old). It never reads the credential store, and Puddle never runs `agy logout`, which would sign the app out too. `agy` itself reads that store, and on a Linux or macOS desktop a locked keyring or a first access may show a prompt (unverified), so the adapter declares `loginCheckKeyring`: the boot sweep and Settings' background re-check skip it there and keep the stored flag, while a launch, a login and an import still ask. Windows checks as before. With no files to compare and no screen verdict, the login watch asks again after login output ("A running login is watched", below). The login hint says the sign-in is the computer user's, shared with the app, and that signing out there signs Puddle out. Sessions run `agy` in the worktree with `--model` and `--effort` from the stored choice (every Puddle effort is one of agy's, and no model list is offered), `--dangerously-skip-permissions` only through the skip gate and `-i <prompt>` for a first prompt; resume is `--conversation <ref>`. `--mode` (accept-edits, auto, plan) equals nothing Puddle stores and is never passed. Each interactive launch refuses an `agy` older than 1.5.28, naming its version, or one whose version it cannot read, saying so, with an `AgentLaunchError`. Antigravity mints its own ids (`presetSessionId: false`): the launch snapshots every id the account holds, another folder's included, and a ref is adopted only when exactly one id appeared since and `cache/last_conversations.json` names it for this worktree (compared through `sameNativeCwd`). A Resume counts only the ids the cache does not name for another folder alone (`resumeCandidates`). Ids are file and folder names only, read from `antigravity-cli/conversations/<id>.db` and `antigravity-cli/brain/<id>/` (docs) and `antigravity/conversations/<id>.db` (the 1.5.30 log), never their content. A subagent's conversation, two launches in the same worktree whose conversations appeared together or a new conversation begun inside the agent leaves two candidates, and then nothing is adopted. Without its hooks no lifecycle channel names the conversation, so the adapter declares `refsBySnapshot` and the daemon captures the ref while the session runs (a window after each launch, then after a typed line and on status changes, §2). A session that synchronises natively leaves its launch window to its hooks, and the capture stands in afterwards only while no hook has named the conversation (K24 review, §2). A placement of the account in the same worktree that has no ref and is not archived blocks any ref its own snapshot does not hold, live and at a Resume (`conversation_ambiguous`), until it is resolved or archived. Lifecycle hooks (K24, `agents/antigravity/hooks.ts`, read in the `hooks.md` bundled in 1.5.30, no live payload seen): the account's `<config_dir>/home/.gemini/config/hooks.json`, Antigravity's global customisation root in the moved home, gets one hook named `puddle-lifecycle`, created at account creation, again at boot and before each launch. A project's `.agents/` and the real `~/.gemini` are never written. Its handlers run the pinned `puddle-signal.mjs` with a 5-second timeout, through the V1 `/bin/sh` dispatcher on POSIX and on Windows through `puddle-agy-hooks-v1.mjs`, which selects exactly as V1 does but runs the helper inside its own Node when that is the pinned Node, so a hook starts one Node instead of two (K24 review, measured with the fake on Windows: a median of 581 ms fell to 417 ms in the plain form and 1,110 ms to 955 ms in the encoded PowerShell form, which a Node or account path with a space still needs): `SessionStart` sends `session_start` with the payload's exact `conversationId` and `cwd` (so a native clear or resume that starts a new conversation rebinds to it), `PreInvocation` (before every model call) sends working and `Stop` sends waiting for input. `PreToolUse` and `PostToolUse` are not used, since the docs give them no meaning of waiting for approval. The helper reads at most 1 MiB, accepts an id of 8 to 128 letters, digits, `_` or `-`, ignores an event whose `hookEventName` differs or whose `rootConversationId` names another conversation (a subagent), and always prints `{}` and exits 0 within 4 seconds, and Antigravity fails these events open. Every other entry in the file is kept as the owner wrote it, Puddle's own hook included when he switched it off. A handler is Puddle's only when it runs Puddle's helper. A file that is not a plain JSON object of at most 1 MiB, or a link in the path, is never written. A session runs with `native_sync: full` only when `agy` is 1.5.30 or newer and Puddle's three handlers are in place and on, and with `native_sync: fallback` otherwise. A hook the owner deleted is put back before the next launch, so only `"enabled": false`, an older `agy` or a file Puddle cannot read keeps the fallback. The hook stays in the file either way, so it reports only for a launch that verified it (K24 review): such a launch sets `PUDDLE_ANTIGRAVITY_HOOKS` to its own signal nonce, and without that match the helper sends nothing. An older `agy` that runs the hook anyway, a headless turn and an `agy` that inherited another launch's value therefore leave the conversation to the snapshot capture. One `agy` process can run more than one top-level conversation (one the conversations skill starts, or a subagent that names no root), so the helper keeps the runtime's conversation, and whether a turn of it runs, in `antigravity-conversation.json` in the owner's private `hook-state/` folder (K24 review). `PreInvocation` and `Stop` of another conversation are dropped, and its `SessionStart` rebinds the session only while no turn runs, which is how a native clear looks. A resumed launch seeds that record with its conversation, and one whose seed cannot be written runs without its hooks. A launch without that folder filters nothing. There are no status patterns, since no screen text has been seen: with the hooks the status follows them, and without them it shows running while output flows. Headless turns (K24, `agents/antigravity/headless.ts`, read in Google's headless docs and `agy --help`, none run signed in) are `agy --output-format stream-json --disable-slash-commands [--conversation <ref>] [model, effort and skip flags as above] [--json-schema <schema>] -p <prompt>`, from 1.5.30 (an older one is refused with an `AgentLaunchError` naming its version). The prompt is the last argument, so one the command line cannot carry (an argument over 100,000 bytes on POSIX, or over 30,000 characters of the whole line as Windows quotes it) is refused before anything runs. The conversation is bound from the `init` event's `conversation_id`. Only `agent_response` steps of that conversation are shown, so a subagent's steps are not. A turn completes only on a `result` whose `status` is `SUCCESS`, replying with its `structured_output` (as JSON) or `response`, plus exit 0. Any other status fails it with the status and at most 1,000 characters of its `error`. A tool that needs approval is soft-denied by agy with a notice on stderr only, so such a turn still completes. Only a programme asks a headless session, so `create` refuses a headless session for any agent without `scriptedTurns` (`agent_mode`), and the puddlang context lists no headless mode for it: Antigravity's headless turns stay unreachable until it has puddlang control. It has no chat view, puddlang control, usage reading, shared profile config, account import or session migration: each hook is absent and the core refuses it as for any agent without it. Puddlang and huddle asks also refuse it by name (409 `scripted_turns_unavailable`), even with full native sync, since no ask can yet be matched to its reply through its hooks. Foreground recognition accepts `agy`, `antigravity` (the macOS and Linux archive's binary) and the downloaded `cli_windows_x64` and `cli_windows_arm64`. It needs a runtime release that lists it (§5, "Selected release, not live owner").

Codex fallback status checks the existing canonical screen after output has been quiet
for two seconds. It reads a bounded visible tail, including the footer below the cursor,
and recognises the composer only when no live interrupt spinner is present. Native turn
signals remain authoritative. Stale, missing or failed screen reads never establish
completion; this observation neither resizes the terminal nor creates another parser.

Codex terminal clipboard delivery is verified against 0.157.1: outside tmux, after a successful native host clipboard write it emits OSC 52 only when `SSH_TTY` or `SSH_CONNECTION` is present. The adapter supplies an empty `SSH_TTY` when absent, preserving any inherited value, so browser viewers receive the copy even under a supervised daemon without SSH environment variables. The separately spawned lifecycle app-server keeps its own environment; direct fallback launches also pass the marker to their embedded backend. This compatibility setting takes effect on launch/resume and requires an updated host daemon; a UI refresh cannot retrofit it into a running Codex process. Codex may still report “host clipboard” even when it also sends OSC 52. See `docs/reports/2026-09-26-codex-clipboard.md` for the live binary and browser verification.

Codex legacy recovery treats its current SQLite state index as fast but not exhaustive: catalogue and resume merge it with top-level rollout metadata. A chat omitted from SQLite until Codex's own `/resume` opens it therefore remains present in Puddle. If the old remote bridge recorded its cwd as the daemon home, recovery may search the account rather than the worktree, but accepts only the unique top-level thread born in the Puddle session's creation window; subagents, refs already owned by another session, and ambiguous concurrent launches remain ineligible.

Claude Code, Codex, OpenCode and Gemini CLI declare exact native lifecycle integration. Antigravity's hooks (K24) give conversation identity and busy and idle status, from 1.5.30 with its hook in place, and `native_sync: fallback` otherwise. Status integration remains independent: Claude Code's status hooks are authoritative and Codex, OpenCode, and Gemini still use `statusPatterns`. Codex's pattern is verified against a live logged-in 0.146.0 PTY; OpenCode and Gemini CLI remain best-effort until their logged-in acceptance runs. Gemini CLI's patterns are 0.73.0's own strings, read in its bundle (K22): busy is `(esc to cancel, <elapsed>)`, drawn only while the model responds, and waiting is its confirmation tip, the trust, auth or API key dialog that replaces the composer, or a composer placeholder. Its composer stays drawn during a turn, so it declares rendered-screen patterns, which decide busy first. `docs/acceptance/phase-7-agents.md` carries the evidence and remaining checks.

When a capability is `false`, degrade gracefully: e.g. no `resume` → offer "new session in the same worktree", pre-filling a prompt that summarises the branch state (`git log --oneline base..HEAD` + `git status`).

Adding an agent = adding one file + registering it; PRs adding adapters must not touch core session logic.

Conversation identity is unique by `(profile_id, agent_type, agent_session_ref)`, not account: accounts in one profile may expose the same native store. A conversation has at most one placement per `(project, canonical worktree)`, but may appear in several projects that register the same repository. Ref recovery uses the catalogue's `native_created_at` when known, otherwise the Puddle row's immutable `created_at`, together with cwd and the pre-launch ref snapshot; it never guesses “newest in this directory”. If no creation-time match exists, resume fails visibly rather than opening an unrelated conversation.

Claude reference recovery reads only a 16 KiB transcript prefix per candidate,
using asynchronous directory/file access. Account usage observation streams native
JSONL in 64 KiB reads; oversized records retain only usage fields rather than
message content. Concurrent reads of one account coalesce. Unchanged totals use
file identity, size, mtime and ctime; changed files are rescanned without assuming
append-only writes. An observation changed during reading is not cached. Partial
or malformed records do not hide later valid records, and replacement/truncation
invalidate old totals. Cache eviction never truncates history or changes totals.

Account usage attribution (protocol 28.72, K18). Every account of a profile reads
the shared conversation store, so counting an account's transcripts counts the
same turns for every account. Each counted turn is instead credited from Puddle's
own record of the runtime owners that held its conversation: each owner's account,
which never changes, and when the owner started and ended (`runtime_bindings`, with
`runtime_segments` for the conversations native switches moved it to). A switch
stops the source's owner before the target's starts. The rule:

- A turn written while owners held its conversation (by its `timestamp`) is
  their account's own. When owners of several accounts held it at that time,
  they share it.
- A turn written when no owner held its conversation is not placed and is shared:
  one older than the conversation's first owner, written after its last or
  between two. That covers history from before runtime owners, turns Claude
  wrote outside Puddle and the copied turns of a fork, if the copies keep their
  times. A turn without a readable time is the own of the one account that held
  its conversation, and shared when several did.
- A conversation no owner held (older than runtime owners, or never run by Puddle)
  is the account's own in its own folder, and shared when read through a link
  into the store.
- An account that never held a conversation skips its file without opening it.
  A conversation Puddle started that never moved and copied nothing counts as
  before, since all its turns are written while its owners hold it.
- An account that is the only account of its agent in the profile shares
  nothing. Every turn it reads that no other account answered is its own.

`agent_usage` counts an account's own turns and `agent_usage_shared` the turns it
shares. A shared turn counts for the accounts that held its conversation, or for
every account reading it through a link when no owner held it, and in no
account's own totals, so no turn is ever the own of two accounts. Owners are read
in pages of 500 with a yield to the event loop between pages, inside the existing
background refresh, with no watcher or timer. The profile's account list is read
after them. The file cache keys each file by its fingerprint and its credit, so
an unchanged file is read again only when its owners or the profile's other
accounts change. Subscription windows are not affected. The adapter reads the time
(`usageStats(account, attribution)`). The rule itself is provider-neutral, in
`agents/accounts/usage-attribution.ts`. The profile popover appends the shared
count to the account's token line ("· 5 shared") on the same reserved line, and its
hover gives both totals and says Puddle cannot tell which account answered them.

### Native catalogue discovery and battery budget

Each adapter's `conversationDiscovery` returns only normalised metadata — ref, cwd, title, parent ref, and native timestamps — using asynchronous, cached, bounded reads. Discovery never reads transcript bodies. The coordinator maps native cwd to its containing canonical Git worktree, then creates an exited, unarchived placement in every eligible project: same profile as the conversation account, same registered repository, non-archived project, and a worktree exposed by that repository. It never crosses profiles or imports into archived projects; unarchiving a project immediately makes it eligible and schedules discovery. Polling updates native titles and existence but never unarchives a placement or grants branch ownership.

Opening or transitioning to a project calls `POST /api/projects/:id/conversations/refresh`. The call returns `204` immediately; concurrent requests coalesce by account while the daemon scans and broadcasts `sessions-changed` for created, recovered, missing, renamed, or re-parented placements. This is activation-driven rather than another browser interval.

Eligible accounts install adapter-declared `fs.watch` roots with per-store debounce. Healthy watchers get one unref'd five-minute safety sweep. A failed/unavailable watch falls back to an asynchronous fingerprint poll beginning at 15 seconds and doubling while unchanged, capped at five minutes. In-flight scans coalesce, metadata fingerprints/cache entries are reused, and accounts with no non-archived eligible project install no watchers. Native deletion is confirmed only after two successful scans (a watch deletion schedules a short verification); a failed scan never advances missing state. Missing placements remain visible with a badge and cannot resume, and reappear immediately after a successful scan sees the conversation again.

**Catalogue presence observations**: a complete native-conversation scan shares one observation timestamp between metadata ingestion and presence confirmation. Completion does not rewrite already-observed rows or replace newer lifecycle timestamps. Missing conversations still require two successful observations, and reappearing conversations clear missing state immediately.

Metadata ingestion runs in one synchronous SQLite transaction per accepted scan, before asynchronous Git mapping. Unchanged native fields receive only a presence update; a failed batch rolls back before publication, and newer lifecycle observation timestamps survive ingestion as well as completion. Codex retains complete dated-tree discovery and merges historical rollouts omitted by its native index; file timestamps are read asynchronously in batches of at most 32. This avoids synchronous per-file work without introducing an incomplete scan or stale worktree cache. Optional internal scan diagnostics report trigger, row count and phase durations only, with no conversation identities or content.

### Errors are never silent

A failure the user cannot see is a bug. Two mechanisms guarantee they surface:

- **Login verification is pushed.** A login PTY's exit only _starts_ the answer: the daemon asks the adapter's own auth check (`checkLoggedIn`) and records the verified flag afterwards — asynchronously, once the login dialog has already closed, when no request is in flight to carry the result back. Whenever `setLoggedIn` actually changes the stored flag, the daemon broadcasts an **`account` WS message** (`account_id`, `profile_id`, `logged_in` — protocol 15.1) to every status subscriber, and the UI patches its cached account lists in place, so the settings badge goes green the moment verification lands rather than on the next unrelated refetch.
- **A running login is watched (K21, 28.73).** Claude Code, Codex and Gemini CLI stay in their TUI after signing in, so the daemon watches each login PTY while it runs (`agents/accounts/login-watch.ts`, one watch per account, keyed by its id and creation time). It wakes on the login terminal's output (once per second at most) and on a fallback that starts at 2 seconds and backs off to 15. It compares the size, modification time and inode of the files the adapter declares (`loginEvidence`), never their content, and runs `checkLoggedIn` only after one of them, or the screen verdict of a presence-only adapter, changed, at most every 5 seconds. An adapter that declares neither files nor a screen verdict (K23, Antigravity) has nothing to compare: there login output since the last check counts as the change, so its status command runs after output at the same rate, and never on the fallback alone. A login of an account already signed in (Re-login) makes no live check, since its old sign-in cannot be told from a new one. A verified new sign-in stores the flag and sends the `account` message again with `login_state: "signed_in"`, so the dialog says "Signed in" and closes by itself. The agent is ended only when that answer has evidence behind it: a declared file changed since the login began, or the screen verdict is `signed_in`. Without either (an adapter that declares neither), the answer may come from files the agent wrote before its browser step, so the agent keeps running, watched, under the keep-open bound below. After an evidenced sign-in the agent may still be writing, so it is asked to end (SIGHUP, or a console close on Windows) once the login has been quiet for 5 seconds, with no output and no change to its declared files, and at most 30 seconds after the sign-in. It is killed 5 seconds after that if it is still there. Every way a login ends checks it: any exit code, including Windows -1 and signals, the dialog's X, Escape or a click outside (`POST /api/accounts/:id/login/close`), and Login opened again, which checks at once. A login closed before a verified sign-in keeps running with the watch on, since the browser step may finish after the window closed, until nobody has watched it for 5 minutes (`LOGIN_KEEP_OPEN_MS`). Then it is ended the same way, and its exit is checked once more. That exit's code is the daemon's own kill (node-pty reports a signal death as 0 on Linux and macOS), so it never renews the account or signs in an agent without a check: only changed files renew it. Deleting an account forgets its watch before its PTY is killed, and its exit checks nothing. No watch, timer or output listener exists while no login runs. A presence-only adapter (`loginCheck: 'presence'`) is never reported signed in from its files alone: during a login its `loginScreen` must say `signed_in`, and a `refused` screen clears the flag and reports `login_state: "refused"`. Outside a login, its "yes" never sets the flag (boot, Settings' re-check, import, the launch check and parity), and its "no" still clears it. `login_state` is dropped for remote leases by profile access and the connector. The flag change itself still reaches them.
- **Settings re-checks the shown accounts (K21, 28.73).** Opening Settings → Accounts sends `POST /api/accounts/verify {profile_id}`, at most once a minute per profile and window, without waiting for it. The section shows the stored flags at once. The daemon answers 202 with how many checks it started, runs them in the background (four at a time, skipping accounts whose login runs and agents without a check or binary, each account at most once a minute), and changed flags arrive as `account` messages.
- **Abnormal PTY exits raise a `notice`.** When an agent or shell exits non-zero without having been asked to, the daemon emits a `notice` WS message (`level`, `title`, and `detail` — the ANSI-stripped tail of whatever the process printed). It is broadcast to **every status subscriber**, not just clients attached to that stream, because the user is usually looking at another tab; the UI renders it as a toast. An exit within `STARTUP_FAILURE_MS` of spawn is titled "failed to start" — the flag-drift and bad-credential case — and the process's own error text is normally the entire diagnosis. Note that the session _status_ cannot classify this: a launch error printed to the terminal is output like any other, so it flips the session to `running` on the way out.
- **Nothing fires for a stop we asked for.** `kill`, `archive` (which kills), a `kill-shell` request, and daemon shutdown mark the stream as an expected exit, consumed by the matching exit. A notice the user learns to ignore is worse than no notice.

Client-side, every mutation is covered by a global handler, so an action can never fail silently because its call site forgot one; local handlers still run for their side effects and report through the same helper, whose message-derived toast id collapses the pair into a single toast.

The login dialog opens on the click, before `POST /api/accounts/:id/login` answers (roadmap responsiveness L5). It shows "Starting the login on the host…" over an empty terminal canvas of its final size, attaches the terminal to the returned stream when the request answers, and shows a refused request's message in its own description, beside the toast. Settings → Accounts, a newly added account and the profile popover share this flow (`features/accounts/login-flow.ts`). While the request is pending the dialog offers no Close and ignores Escape and outside clicks, because the host starts the login terminal as it answers and a dialog closed before then would leave that terminal running with nobody to see it. The wait is bounded at 30 seconds, after which the dialog reports that the host did not answer and that Login again attaches to a login it may have started. A login PTY already running for the account is attached again rather than started twice, as before. When the host reports the sign-in (28.73), the dialog shows "Signed in." and closes after 1.5 seconds. It listens for that report from the click, not from the host's answer, since Login opened again checks at once and the report can arrive first: one reported while the request is pending is kept and shown once the terminal attaches, so the agent's later exit (-1 on Windows) does not read as a failed login (K21 review). A refusal stays in the description. Closing the dialog by hand while its login still runs sends the close request without waiting for it, and when the reply says the login keeps running, one notice says so. A host before 28.73, or a remote transport, gets neither request, and the login is judged when its terminal ends.

### Is the agent even installed?

`binary` is resolved on the daemon's PATH (already extended with `config.agentPath` at boot — §11). On Windows the lookup follows PATHEXT (`claude` finds `claude.exe`, an npm-installed `codex` its `codex.cmd`) and searches only absolute PATH entries, never the working directory. Every agent CLI call outside a PTY (sign-in checks, version probes, `claude -p /usage`, `opencode export`, Claude job inspection) goes through `agents/agent-process.ts`: identity on POSIX; on Windows it resolves the same way, starts an npm shim as `node <script>`, hides the console window and merges the environment case-insensitively. Nothing may spawn an agent without checking it first: node-pty does **not** fail loudly for a missing executable — on macOS its spawn-helper `execvp`s and returns 1 — so an absent CLI otherwise produces a PTY that dies instantly with no output. A login dialog then flashes open on an empty terminal and vanishes, and a session goes `starting → exited` with nothing to explain why.

`assertBinaryAvailable` (`agents/binary.ts`) therefore guards login, session create/resume, migration and hand-off, rejecting with **`424 agent_not_installed`** and a message naming both the executable and the `agentPath` setting. It runs **before** `checkLoggedIn` everywhere, and the boot re-verification sweep, Settings' re-check and every login check (the watch, a closed dialog, an ended login PTY) skip uninstalled agents: adapters answer `checkLoggedIn` by asking their own CLI, so an absent binary would otherwise clear a perfectly good `logged_in` flag. On Linux and macOS the boot sweep and Settings' re-check also skip an adapter with `loginCheckKeyring`, whose check could raise a keyring prompt on the host's desktop (K23 review). `checkLoggedIn` resolves only with an answer the agent gave. A check that could not run or whose answer could not be read (a timeout, a signal, unreadable output, a Codex exit other than 0 or 1) rejects with a message that holds no command output (K21 review). Every caller then leaves the stored flag alone: the boot and login checks write nothing, import keeps the new account as created, and the check before a launch refuses with `409 account_logged_out`, saying the check did not answer, without clearing the flag. A check that could not ask because the agent is too old or its version cannot be read rejects with an `AgentLaunchError` saying which, and the check before a launch shows that message as it is with `409 agent_launch_failed` (K23 review), the flag again left alone. Lookups are cached for 30 s, so installing an agent mid-session un-sticks the UI without a daemon restart.

### Kept login answers

Each login check starts the agent's CLI (`claude auth status` takes 220 to 570 ms on a quiet machine). The daemon therefore keeps one answer per account and kind (`agents/accounts/login-answers.ts`). `subscription` is the scrubbed `checkSubscriptionLogin` that profile parity and the connectors check use. `launch` is `checkLoggedIn`, which the check before an agent create, resume, runtime restart, move and hand-off uses. A positive answer is reused for 60 seconds. A negative answer or a check that throws is never kept, so the next caller asks again. The check before a launch accepts a fresh positive answer of either kind, since a subscription login also lets the agent launch, and runs `checkLoggedIn` when there is none, still before anything is stopped, created or written. One check runs per account and kind at a time, and callers that arrive meanwhile share its answer. An entry is only the time of a positive answer, with no process output, keyed by the account's id and creation time, at most 128 entries.

An account's answers are cleared by any exit of its login terminal (`AccountObservations`), by `PATCH` or `DELETE` of the account (`http/routes/accounts.ts`), by a stored login flag that changes to false (the daemon's `onLoggedInChanged` handler) and by an agent launch that fails (`SessionService.spawnAgent`). A clear also drops the result of a check in flight. Its caller still gets that answer, but it is not kept, and the account's next check starts only once it has ended. A login revoked outside Puddle can go unnoticed for up to a minute, and Claude then shows its own login screen in the session. Nothing here runs on a timer.

`GET /api/agents` reports `binary` and `available` per adapter so the UI disables the add-account and login affordances up front, with a plain inline note, rather than letting the user click into a guaranteed failure. Both fields are optional on the wire; a daemon that omits them is assumed available.

From 28.74 (K22) it also sends `account_import` for an agent with `importConfigDir`, carrying the adapter's `importExample` as `example` when it has one (Claude Code: `~/.claude`). The add-account dialog offers the optional existing-folder field, and the sentence about copying an account in, only for such an agent, with that example as its placeholder (`features/accounts/account-import.ts`). A 28.74 host that omits the object for an agent means it imports nothing, so a Gemini CLI, Codex or OpenCode account is offered no folder. An older host omits it for every agent, so the dialog keeps the field there without an example, and the host refuses an import it cannot do.

From 28.75 (K23) it also sends `single_account: {note}` for an agent whose adapter declares `singleAccountPerHost`: one that keeps its sign-in for the whole computer user outside its config dir, so a second account could only drive the same sign-in under another name. The host holds at most one account of such an agent across every profile. `POST /api/accounts` refuses another with 409 `single_account` and the note as its message, before any filesystem change and again in the same tick as the insert, so a request that waited meanwhile cannot slip a second one in (`agents/accounts/single-account.ts`). Removing that account makes room for a new one. The add-account dialog shows the note in its description before the name field, the agent's row in Settings, Accounts shows it in place of the usual line, and its Add account button rests once this profile holds that account (`features/accounts/single-account.ts`). An account another profile holds is not visible there, so the host's refusal is shown as an error. The rule is adapter metadata: the core names no agent.

From 28.76 (K25 review) it also sends `skip_downgrade_check: true` for an agent whose adapter has `promptsRestoreRefusal`: the host may refuse a resume or account switch of it that turns skip-permissions off (§11). Whether it refuses depends on the installed version, so the flag only tells the migration dialog to wait for the preflight's `skip_downgrade_refused` before it says that prompts return. Codex sends it. The rule is adapter metadata here too.

### Continuing work across accounts and agents

Two tiers, surfaced as one "Continue on…" action in the session menu (and offered proactively when `limitReached` fires, or taken automatically by auto-continue — see below):

- **Tier 1 — same agent, different account (migration).** The conversation does **not** move on migration — it already lives in the profile's **shared conversation store** and is reachable from every account. Migration then stops the session's process (it has usually already exited — credit exhaustion), updates `sessions.account_id`, and runs the normal resume path with account B's env; same worktree, same branch, same conversation, different credentials, recorded in an `events` row. Implemented as `POST /api/sessions/:id/migrate {account_id}` (§6) with a strict fall-through: (a) the target reads the conversation through the shared store's symlink → no files move; (b) otherwise, an agent that implements the `migrateSession` adapter hook copies its state across (rolled back on a later resume failure); (c) neither → `409 migration_unsupported`. A switch never leaves the session stopped when it could resume (`sessions/migration/adoption.ts`, `stay.ts`). On Windows, before anything stops, both accounts must be able to hold a junction to the shared store: a junction is created under a staged name in each account's store parent (created if missing, where boot reconcile removes a staged link a crash leaves) and removed at once. An account whose config dir Puddle did not create, or whose store parent is a link, cannot pass, and it or a volume that refuses a junction answers `409 migration_unsupported` with nothing stopped (a busy probe goes on). After the stop, a Windows adoption the store refuses as busy is tried again after waits of 200, 400, 800, 1600 and 1500 ms (4.5 s in all), never by copying, and every attempt rechecks the session and authority. The waits run inside the daemon's single lifecycle lock (`native-conversation-switch`), so while a store stays busy every other session's create, Resume, auto-resume and stop waits too, for at most the 4.5 s plus the six attempts. That cost is accepted: the store is busy only while a scanner or indexer holds it, and ending early for unrelated work would leave the switch undone. When the switch fails after the stop and before the target's launch (the target still cannot see the conversation, a `migrateSession` copy failed, or the target changed), the session resumes on its original account without the continue prompt, records `resumed`, and the answer is a 409 whose message ends "The switch was not done and the session continues on the original account." It keeps the original error's code (`migration_unsupported` for one that was not an ApiError, whose text is not repeated). That resume runs only while authority holds, the session is exited or interrupted on the source, unarchived and unchanged, and no owner is bound or selected. Before it, the source must still see the conversation. A Windows adoption that moved the store and could not put it back links the old name to the shared store directly, and if even that is refused the switch relinks the source account (`backfillAccount`, never by copying) before the resume. If the source still cannot see the conversation, nothing is launched. If that check or the resume fails, the session stays stopped on the source, resumable by hand, and the message says so. A session the switch did not stop (one already exited) is not started. A target launch refused before it could start counts as a failure before the launch: the account goes back to the source and the session resumes there the same way. That covers the launch's last check (the target logged out or its permission default changed), a stored launch option, admission and the provider's protocol check, anything before the independent launcher records its launch intent, and on the legacy backend anything before its spawn. A launch that may have started (intent recorded, or the legacy spawn reached) is left on the target as before. Linux and macOS make one adoption pass with no probe and no retry. Only (a) is used for claude-code — the shared store supersedes its (still-declared) `migrateSession` capability, kept for agents whose state can't be shared this way. Per-account state that is not part of the conversation dir is copied by task carry-over (below).

  Independent runtimes use the same migration flow in `sessions/migration/`. Validate the target login before stopping the exact source owner; require its committed clean exit, including PTYs and provider resources, before copying state or changing account. Recheck source placement/native ref, both accounts, profile authority and permission policy across asynchronous work and immediately before replacement launch intent. A lost stop reply is observed rather than resubmitted. Copy rollback is allowed only while no replacement launch has been admitted; a failed or unconfirmed admitted launch retains its target account and copied data for inspection. Shared-store failures retain the existing explicit-resume behaviour. Legacy and already-exited placements share the same provider-owned availability paths.

  **Continue prompt.** A migration can carry a prompt for the resumed agent (`migrateSessionAccount`'s `prompt` option, passed through `SessionService.migrate` to the shared resume spawn as the launch prompt). The adapter's `resumeArgs` places it as the last argument, so Claude Code receives it after `--resume <ref>` and starts a turn with it on the target account. A blank prompt sends nothing. A prompt whose first non-whitespace character is `-` is refused with 400 `invalid_continue_prompt` before anything stops, because the agent could parse it as an option. On a Windows host the switch then plans the target's resume launch exactly as the owner will (`assertWindowsResumeLaunch` in `sessions/migration/windows-continue.ts`, through `planPtySpawn`), after the launch is prepared and before the stop. It resolves the binary and never spawns. A prompt with a line break is refused with 400 `invalid_continue_prompt`, since a Windows command line cannot carry one. When the agent resolves to a batch file that starts through cmd.exe, a prompt containing `%`, `!` or `"` is refused with the same code and a reason naming the character. Any other argument cmd.exe cannot carry, such as a `%` in the agent binary's folder or in the account's config directory (Claude's `--settings` path), is refused with 409 `migration_unsupported`. A whole command line of 32,767 characters or more is refused with 400 `prompt_too_long` when a prompt is sent, otherwise with 409 `migration_unsupported`. Each refusal leaves the session running on its own account. A `.exe` or an npm shim that unwraps to node passes `%`, `!` and `"` through unchanged. Headless sessions take their prompt on stdin and are not planned. Linux and macOS do not run this check. Auto-continue sends the profile's continue message (below). From 28.66 a switch by hand (`POST /api/sessions/:id/migrate`) sends the same message when the session stopped mid-turn, so a chat that stopped at a limit goes on by itself on the other account (`sessions/migration/last-turn.ts`). The daemon decides inside the lifecycle lock, before the switch validates the prompt and stops anything (`manualContinuePrompt`). From 28.69 (K15) a switch by hand while a turn runs stops the turn and continues it on the other account with the same message, as an interrupted turn is. Before 28.69 a running turn sent nothing. The newest transcript page (at most 16 entries, built by the transcript service from the file's tail within its page bounds) decides when it can, whatever the session's status: the message is sent when the last entry on its active chain is a user message, a tool result or an API error row (`unanswered`), or a tool call with no result after it (`in_flight`: the call still runs or waits at its permission prompt), by `lastTurnState` in `@puddle/shared`. A reply whose `stop_reason` is `tool_use` is in flight too: Claude Code writes each block of a response as its own record, every record carries the response's stop reason, and the call's own record is still to come or too large to read. It is never sent when that entry is any other reply, a command or a marker such as the user's own interruption, even at a recorded limit and even while the status still reads `running`. Claude Code's placeholder reply is hidden from the page (K20, Claude projection below), so a page that ends in a stopped call's interrupted result and that placeholder is `unanswered`: a switch by hand after a Resume that sent nothing still continues the stopped turn. The status cannot decide alone: Claude Code fires no hook when a permission prompt is answered, so a session shows `waiting_input` for as long as the approved command runs. The reviewed fingerprint binds `busy`, so a turn that started after the review refuses the switch before anything stops. When the page cannot say (no turn on it, an unfinished only line, no transcript, or a read that fails or takes more than two seconds, `LAST_TURN_WAIT_MS`), the message is sent when the session's status is `running` and the owner serving it does not say that no turn is open (K15 review: its last reported state observes native turns fully and its turn control is ready, `runtime/controller/turn-idle.ts`, so an owner started before the start-time wait above cannot send into a finished turn with its stale `running`), or when the session shows a limit (`limit_reached_at`, the open limit of the owner serving it, on its own account, read before the stop request hides it) whose source is the owner's hook or its status row (`SessionStore.limitSource`), or when the session holds a continue message a failed switch kept (A switch that does not start, below): after such a switch the session names the target and the switch's stop hides the first owner's limit, so the kept message is the evidence left (K4). That switch then sends the profile's message once and its launch clears the kept one, so a later Resume sends nothing. A plain screen match never decides, since a reply that quotes the limit banner leaves one, as automatic continue already knows. So a chat whose last turn finished cleanly waits for the owner as before. The two-second bound is the longest the read holds the lifecycle lock. The text is the profile's `autoContinueTemplate` read after the transcript read, the default when absent and none when blank, checked before the stop like automatic continue's, with the same refusal codes. A switch that fails and resumes on the source never sends it. This assumes Claude Code 2.1.303 submits a positional prompt given after `--resume <ref>` (fact 11, not yet seen on a real account), as automatic continue does.

  **Task carry-over.** A session's task list is per account, outside the shared store. Every migration copies it from the source account into the target (`sessions/migration/carry.ts`), through the optional adapter hook `carryAccountState(ref, source, target)`, after the source owner has exited cleanly and before the account changes, on the manual and the automatic path alike. Both account folders must pass the owned-directory check first. For claude-code (`claude-code/carry.ts`) the list is `<config_dir>/tasks/<session id>/`, with every character outside `[a-zA-Z0-9_-]` replaced by `-` as Claude names it, and the legacy `todos/<id>.json` and `todos/<id>-*.json` files of older versions. Claude 2.1.303 names a session's list after its session id and no longer writes `todos/`, read from the binary's strings and not yet seen with a signed-in account. A list named by `CLAUDE_CODE_TASK_LIST_ID` or an agent team is shared between sessions and is not carried. The copy (`agents/accounts/carry-files.ts`) never moves or deletes a source file and reads only regular files, never through a link, each at most 4 MiB. Every folder between the account folder and the list (`tasks`, `tasks/<id>`, `todos`) must be a real folder, never a link. A list folder with more than 4096 entries is not carried. `todos/` is shared by every session of the account, so it is read up to 262144 entries, and past that its files count as skipped. It writes only through real folders, skips lock files, keeps a target file that is equal or at least as new, writes each file under a temporary name and then links a new file into place (which fails rather than replace one that appeared meanwhile) or renames over an older copy, and keeps the source's modification time. After each carry, both accounts record the sha256 of every task file they hold for the list in a Puddle ledger, `<config_dir>/puddle-carry/tasks/<id>.json` (`agents/accounts/carry-ledger.ts`). A session that comes back to an account finds the files it left there on the first stint. A leftover task file the source lacks, which still holds what the ledger recorded, was deleted while the session ran elsewhere, so it is removed and the list matches the source. This needs a record in both accounts. Any other leftover, or a missing record, means the list went its own way on that account, and none of the list is carried then. A list that is not carried drops both accounts' records, so no later carry trusts them. Whatever is not carried stays in the source account and the migration goes on, with one warning notice, "Task list not carried over", naming the account that kept it. When the launch fails before it is admitted and the session goes back to its source account, the files and folders the carry created are removed again, and only those, and a file someone rewrote since is left. Stale files it removed are written back with their modification time, unless the name was taken again, and both ledger records return to what they held. A shared-store session that stays on the target after a failed launch keeps the copy for its next resume there.

  **Folder trust.** Claude Code asks once per folder and account "Is this a project you created or one you trust?", with "No, exit" as its default answer, and a resumed session waits at that question in the terminal (seen 2026-12-11 with Claude Code 2.1.303 on Windows, after a switch to an account that had never worked in the folder, and not on the way back). The owner confirmed on 2026-12-11 that his answer on one account of the profile goes with the chat to another account for the same folder. Every switch, by hand or automatic, carries it (`sessions/migration/folder-trust.ts`) through the optional adapter hook `folderTrust` (`read(account, folder)` and `carry(source, target, folder)`), once the source has stopped and the reviewed impact held, after the task list carry and before the session's account changes, with the session's worktree as the folder and both account folders checked as Puddle's. So a switch refused by its own checks, or by a changed review inside the stop queue, writes nothing. A switch that fails later, at the target's launch, leaves the carried acceptance in place (the owner's own answer for that folder). The target is never written while it may be busy: a runtime owner bound to it, a session row on it in `starting`, `running` or `waiting_input` (`accountHasLiveSession`, the rule shared config uses), or an agent process Puddle itself runs in its folder (a login check or a usage probe). This is read in the same tick as the write. An agent started outside Puddle with that folder is not seen. The outcome is `trusted` (the target already accepted the folder), `carried` (the source accepted it and the target took the same acceptance) or `asks` (anything else, including any failure). For claude-code (`claude-code/folder-trust.ts`) the answer is assumed to be `projects[<folder>].hasTrustDialogAccepted` in the account's `.claude.json`. That shape is public knowledge of Claude Code and has not been verified by reading a real file. A key matches the folder, its real path or any folder above either, compared with separators and, on Windows, case folded, because Claude Code walks up from the folder and counts any trusted folder above it (assumed from public knowledge like the shape). A key for a folder below or beside it never matches. Whether Claude Code also counts the repository's own key for a linked worktree outside the repository is not known, so that key is not counted and the outlook there is `asks`. The source's nearest accepted key is copied exactly (the folder's own when it has one, else the nearest folder above), and only that value is set on the target's entry for it, creating the entry (and the `projects` map) when absent. The write parses the file, changes that one value and renames a temporary file over it only while it still holds what was read (`updateJsonFile`), within the same 16 MiB bound as the shared MCP servers. A missing target file is never created, and a corrupt, oversized or linked file, a `projects` that is not an object, an entry that is not an object or an answer that is not a boolean, on either side, writes nothing. Nothing else of the file is read, logged or returned, and no credential file is touched. Logs name the account ids and a fixed reason. The carry is not undone when the switch goes back to the source: it only records an answer the owner gave for that folder on another account of the profile. A switch by hand goes on when the agent will ask. An automatic switch asks `selectContinueTarget` with the session's folder, so an account that would ask is no candidate (below), and the migration (`requireFolderTrust`) reads the same outlook again without writing before anything stops and refuses with 409 `migration_folder_trust` and nothing stopped when it says `asks`. If the carry itself then answers `asks` after the stop (the target became busy meanwhile), the automatic switch refuses with the same error and the session resumes on the source, as any switch that fails before the target's launch does. The Continue on dialog names the target in its preflight read (`?account_id=`, 28.70) and gets `folder_trust`, the same outlook read without writing, which it shows as one line (Folder trust in the migration dialog, below). The question also sits in front of a project's `.mcp.json` servers and other per-project approvals, which are not carried.

  **Auto-continue target selection.** `selectContinueTarget` (`sessions/migration/target.ts`) picks the account a limited session would continue on. The auto-continue coordinator calls it. Candidates are the other accounts of the session's profile and agent. With the agent's binary missing it checks nothing and answers `not_installed`. Each candidate first has its transcript retention floor applied, and an account whose floor cannot be confirmed is excluded without any check, because any start of Claude in its directory may start the sweep. Then it needs a live login check (at most four candidates are checked at once): the adapter's optional `checkSubscriptionLogin`, which ignores API credentials in the daemon's environment, or `checkLoggedIn` for an adapter without it. Claude's runs `claude auth status` with the usage probe's scrubbed environment. The check and the capacity rule below are shared with the profile parity check (`agents/accounts/account-checks.ts`). The stored login flag is neither trusted nor written. A candidate whose check throws is excluded as `check_failed` and the others still answer. Usage comes from two sources: the adapter's optional `liveRateLimits(account)` hook (usage source `live_report`), which for claude-code reads the status line's `rate_limits` windows from `puddle-status.json` without starting a process, and `subscriptionUsage`. The status line windows count only when the record is under ten minutes old, is not dated more than a minute ahead and no window in it has passed its reset time. When both sources answer, every window from both counts, so the lower capacity wins: the record says when the helper last ran, not when Claude last heard from its API. Only the windows that apply to the session's model count (K19). The coordinator passes the session's stored model (`agent_model`, the one the switch passes on with `--model`), and the adapter's optional `usageScopes` hook places it in a model family and each window key in one family or in none. A window in no family (the session window, the all models week) always counts, and a window named for one family counts only for a session of that family. For claude-code (`claude-code/usage-scopes.ts`) a key `week-<family>` or `session-<family>`, with an optional `-only`, names that family (`week-fable` is "Current week (Fable)"), and a model names a family when exactly one of `fable`, `opus`, `sonnet` and `haiku` appears in it (`haiku`, `claude-haiku-5-5`, `opus[1m]`). Puddle fails closed: a session without a stored model (it runs each account's own default, which Puddle cannot read), a model the adapter cannot place (`opusplan`), an adapter without the hook, a window key that names something else (`week-opus-fable`) and a limit whose text names another model than the stored one (the model was changed in the terminal, which Puddle does not see, `sessionFamily`) all count every window. So a Haiku session can continue on an account whose Fable week is spent, and a Fable session cannot. A candidate's capacity is the smallest `100 - used_percentage` across the windows that count. An account with no such window is excluded, and so is one with no capacity left. The model windows come only from `subscriptionUsage`: the status line holds the whole account's windows. So where the adapter's `usageScopes` places windows in families, an account whose `/usage` probe answered nothing is excluded as `usage_unknown` however fresh its status line, whatever the session's model (K19 review, `sessionCapacity`). For an adapter without the hook a fresh status line still answers alone. An account whose runtime owner reported a usage limit in the last hour (any source, open or cleared, the account read from the owner's binding) is excluded unless every window that counts now reads under 90 percent used. When a family counted, the answer names it (`model`, "Fable"), and the coordinator's capacity notices name it: "No other account is signed in with capacity left for Fable." The eligible candidate with the largest capacity is the target, the lowest account id on a tie. No eligible candidate gives no target. For a session that runs without permission prompts (K12) the coordinator asks for the same permission mode (`skipPermissions`): a candidate whose launch would not skip them (`skipPermitted` in `sessions/skip-permissions.ts`: the profile gate, the account's own opt-in and the adapter's capability) is `prompts` before any retention, login or usage check, so the agent never starts there, and with no target left while any candidate is `prompts` the answer is `no_unattended`. Given the session's folder (Folder trust, above), a candidate whose agent would ask whether to trust it, or whose answer cannot be read, is `folder_trust`, also before any check, and with no target left while every candidate is `folder_trust` the answer is `no_trusted`, which refuses with one notice: "Every other account would ask whether to trust this folder, and nobody is there to answer." When only some are `folder_trust` (and none `prompts`) and the others had no capacity or failed a check, the answer is `no_trusted_capacity`, with the notice "No other account is signed in with capacity left and already trusts this folder, and nobody is there to answer its question." Whether the session runs without prompts is its stored `skip_permissions`, which every launch writes back as it actually used it (a launch that cannot skip them turns it off), never a guess from the source account's opt-in. The answer lists every candidate with its outcome, capacity and usage source, and holds no usage window or command output.

  **Profile parity.** `GET /api/profiles/:id/parity?agent=<id>` (protocol 28.44, `agents/accounts/parity.ts`) compares the accounts of one agent in a profile, for the parity panel and the move dialog's remaining capacity. Each account is answered on its own, at most four at once. A check that throws fails closed for that account and that part only, logged with the error's kind and never its message. Before anything starts the agent for an account, its directory must pass the owned-directory check and its transcript retention floor must be on disk. Otherwise `login_check` is `retention_unconfirmed` and nothing runs for it. With the binary missing it is `not_installed`. `logged_in` is the live login check described under target selection, the scrubbed one where the adapter has it, through the kept login answers (a positive answer is reused for 60 seconds, see "Kept login answers"). A positive answer sets a stale stored flag. A negative one leaves the stored flag alone, because an owner who launches on an API key is logged in for every other purpose. `usage` holds the `subscriptionUsage` windows and the time that probe ran (its answers are cached up to five minutes), counted only for a logged-in account, and the adapter's `liveRateLimits` report when it is fresh by the target selection rule. The usage read starts with the login check when the stored flag says logged in, and after a positive answer otherwise. When the live report is fresh no usage read starts: only windows the adapter already holds from a read in the last five minutes that worked are added. The config comparison also runs beside the login check. `remaining_percentage` and `source` follow the target selection rule over every window parity holds (no session, so no model narrows them), null unless the account is logged in and a window is known. When no usage read started, these are the live report and the kept windows only, so the capacity can be higher than target selection would compute after its own `claude -p /usage` probe. `retention_days` is the account's effective value, read after the floor through the optional adapter hook `transcriptRetentionDays` (Claude's reads `cleanupPeriodDays` from `settings.json` without following a link). `config` has every shared config category. While `sharedAgentConfig` is on it holds the adapter's comparison, the same one an apply would act on, writing nothing, with each item's name, state and digests. A category is `checked` when the adapter's `sharedConfig.categories` names it (Claude compares `claude_md`, `skills`, `agents`, `output_styles`, `settings` and `mcp_servers`, not yet `memory`). A comparison that fails gives `error` (`foreign_config_dir`, `corrupt_ledger` or `failed`) and no items. `connectors` is `not_checked` here. `connectors_url` is where the agent's connectors are managed, from the optional adapter hook `connectors`.

  `POST /api/profiles/:id/parity/connectors?agent=<id>` lists connectors only on request, because Claude's `claude mcp list` starts every configured MCP server for a health check (2.1.303). It runs per account after the same floor and login checks, in the account's own folder so no project's servers start, with the scrubbed environment, and keeps only lines naming a `claude.ai <Name>` connector. Every other line, which may carry a server command with credentials, is dropped unread. An account whose listing names connectors is `checked`, one that answered with none is `not_listed` (Claude may not show them there, so check in the Claude app), and `logged_out`, `not_installed`, `retention_unconfirmed`, `unsupported` or `failed` say why nothing was listed. `missing` holds the names another account listed and this one lacks. Connectors are added at `https://claude.ai/customize/connectors`. Whether `claude mcp list` shows connectors, and under that name, needs a signed-in account and is not verified. Both routes are local and SSH only: neither is in the remote allowlist.

  **Parity panel.** On a host with application 28.44 or later, Settings → Accounts has a "Compare accounts" disclosure under each agent that has an account (`features/settings/sections/parity/`). It reads the parity report only when the owner opens it and on its "Refresh", never on a timer, on focus or on reconnect, and never retries, because each read starts the agent's login check for every account. The report is cached for a minute. The move dialog shows the target's capacity only from a current report the cache already holds, and never reads one itself. A login, an account added, renamed or deleted, and a profile settings change mark the cached report stale without reading it, so the next opening of the panel reads afresh. Each account is one outlined island with its label, the login state as quiet text (warning colour when not logged in or when the check could not run), its remaining capacity rounded down, its usage windows and its transcript retention. While shared config is on, the island lists every item not in sync with its category and state and counts the rest, and names the categories the agent does not compare yet. "Use shared" (reset) is offered for a `claude_md`, `agents` or `output_styles` item that is `local_change` or `missing` and has a shared file. "Make this the shared version" (adopt) is offered for one that is `local_change` or `extra` and has an account file. Both need both digests in the report and send them back as `expected_account_sha256` and `expected_shared_sha256` after a confirmation dialogue. The dialogue warns of a loss only when a file is replaced. A side with no file is only added to. For an `mcp_servers` item only "Make this the shared version" is offered, for a `local_change` or `extra` server, and its dialogue says each account receives the server once no session runs there. "Use shared" is never offered for a server, since the daemon refuses it. Skills, settings keys and conflicts are shown as information only, since the daemon refuses those actions. A 409 `shared_item_changed` says nothing was written and reads the report again. The request is never sent again. A reply is folded into the cached report and the report is not read again: Apply and "Make this the shared version" reply with every item of every account they compared, which replaces each account's items, and "Use shared" with the one item it changed, which replaces that item. Login, usage and connectors stay as read, and the report keeps the age and any stale mark of that read, so a fold never makes an old login or capacity look current. The connectors answer is folded the same way. A refusal, a lost reply, or a reply naming an account of the agent that failed or that the report does not hold reads the report again. The panel's tray has "Refresh", "Apply shared config" (only while shared config is on) and "Check connectors" (only for an agent with a connectors page). The connectors answer is shown in each island until the next read, with "Manage connectors" linking to `connectors_url`. Every panel action waits while a read, an item action, Apply or a connectors check runs, so a read cannot replace the report while a check is still answering.

  **Auto-continue.** The profile setting `autoContinue` (protocol 28.43, default off, host-local, never synced) lets the daemon move a session at its usage limit by itself (`sessions/migration/auto-continue.ts`, `AutoContinue`). It reads the open `runtime_limits` rows by the same binding rule as `limit_reached_at`: the selected owner's open row for its active segment on the session's own account, with the binding `prepared`, `running` or `exited` and no stop request, so a lost or failed owner never counts. A plain screen match (source `screen`) is never acted on. Only the turn-failure hook (`hook`) and status-row (`status_row`) sources are. The coordinator listens to the reconciler, waits until the owner's observations are settled and decides each limit once. A change that arrives during a pass starts another pass when it ends. A limit whose session, account or profile settings cannot be read is looked at again until its age limit, then recorded as expired without a notice. With the setting off a limit is recorded as decided and nothing happens. A limit older than five minutes is dropped without a notice, so a restart never raises a backlog. A limit first seen while its turn was still running may wait up to 30 minutes for that turn to end. The coordinator waits until the session is `waiting_input` or `exited`, so Claude's wrapping-up turn is never cut short. It then refuses, with one warning notice, when the continue message is refused (below), when an automatic switch of the session ran in the last 30 minutes (one its own checks refused before it stopped anything does not count, K13, below), when it moved three times in the last 24 hours (failed attempts count) or when the migration preflight shows anything a switch would interrupt: any `process` entry whatever its age, entries past the list bound, or a `reason` (`inspection_failed` when the process table cannot be read in time, on Windows too). MCP servers alone do not refuse. On a Windows host it switches by itself as on Linux and macOS. There the continue message is first checked against the session's own agent as its launch would be (a line break always, `%`, `!` and `"` when the agent starts through cmd.exe, and the 24,000-character prompt budget), and a refused message raises one notice naming the reason and pointing to Settings, Sessions, before any preflight, so nothing is stopped. The switch itself repeats the full launch check before the stop (Continue prompt, above), and a target launch refused before intent resumes the session on its own account with its own permission mode. The preflight runs once per limit, after its turn has ended, never on the two second wait poll. A preflight that still sees a turn running makes it wait. Then it asks `selectContinueTarget`, which also keeps the session from moving back to an account limited in the last hour, and refuses with one notice when no account qualifies. A session that runs without permission prompts asks only for accounts that would run it the same way, because nobody is there to answer a prompt in the continued turn, and with none it refuses with one notice: "This session runs without permission prompts, and no other account that does is signed in with capacity left." It never turns the skip on for an account that did not opt in and never falls back to one that would ask. The migration checks this again (`keepPermissions`) at every check before the source stops, the stop queue's own included, and refuses with 409 `migration_prompts` when the target's opt-in or the profile gate changed in between. It does not check it after the stop: a gate closed by then puts prompts back on every account, so the move finishes with prompts on rather than going back to the account at its limit. A target opt-in cleared after the stop is refused as any account change is, and the session resumes on its own account. Before acting it checks that the limit is still open and undecided, writes its claim to `auto_continue_attempts` (migration 054, keyed by owner and limit) and only then calls the migration, with the preflight's fingerprint as `expected_preflight` and a stricter review that refuses inside the stop queue when the recomputed preflight shows anything to interrupt, young processes included. It also passes the stored model it read when the decision began (`expectedModel`, null for none), whose windows chose the target. The model picker stores a new choice without waiting for the switch, and the switch launches the stored model, so the migration refuses with 409 `migration_model_changed` and nothing stopped when the stored model differs at any check before the source stops, the stop queue's own included (K19 review). Like any failed migration this is recorded and counts as an attempt. The check stops with the source: a choice stored after the stop is launched on the target. A restart therefore never repeats a switch or a notice. A failed migration is recorded and raises one notice, whose text is the API error's fixed message, never an unexpected error's text. Each notice names "Continue on…" only when the session menu offers that item, and carries the reason alone as `auto_continue_reason` (28.67) for the chat's limit banner (§12). The message the moved session receives is the profile setting `autoContinueTemplate` (synced), the neutral "Continue." when absent and none when blank. It reaches Claude as a user turn and shows in the chat as the owner's message, so the default tells the agent nothing about accounts or limits. A stored value equal byte for byte to the earlier default ("This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.", which Reset to default saved literally) is read as the default (`continueTemplate` in `@puddle/shared`) by the daemon and by Settings, and nothing is rewritten. Any other value is the owner's own and is never changed. A message whose first non-blank character is `-` is refused with 400 `invalid_continue_prompt` when it is saved. On a Windows host a saved message the launch would refuse (above) is refused the same way, but only when it changes, so a message the host already holds never blocks the other keys of a patch. One an older host stored, or a refused one, is refused with a notice at the first limit. The coordinator pauses and drains with host maintenance before the session service and closes at the start of daemon shutdown. Claude's own wait-and-continue (2.1.234 and later, docs) is untouched while the setting is off. With it on, Puddle moves the session once the turn ends, which stops the old process.

  **Auto-continue at a reset** (K13, continuity fix F17). When automatic continue refuses a limit only because no account had capacity (`no_eligible`, `no_unattended` or `no_trusted_capacity`), it decides that limit once more after the first account resets (`sessions/migration/redecision.ts`). Reset times come only from the agent's live report (`liveRateLimits`, the status line for Claude Code, read by `reset-time.ts`). Of the windows that apply to the session's model (K19), those at 90 percent used or more hold the account, and its reset is the latest of theirs that has not passed. A holding window without a time leaves the reset unknown, and so does a report dated more than a minute ahead. A limit whose text named a model ("You've reached your Fable limit") is held by that model's window, which the status line never carries, so its reset is unknown too and nothing is stored. An older report is still read, since usage only grows within a window. The usage reader gives its resets as free text, which is not parsed. The resets read are the source's and those of the candidates refused as `exhausted` or `recently_limited`. The earliest, when it is at most seven days ahead, is stored with the refusal in one transaction (`auto_continue_redecisions`, migration 058, §3), bound to the placement, the account, the native conversation, the stored model, the model the limit named and the newest session event. At most 64 entries are pending at once. Nothing is stored without a known reset, past either bound, after a failed target selection, without an exact native conversation or when the owner used the session since the limit, and nothing at all with the setting off. When an entry is stored, the notice and the held limit notification say when Puddle tries again, in the host's time zone, named since the chat banner's own reset time is in the browser's, and the banner's 24-hour clock: "Puddle will try again after the reset at 13:00 UTC." or "Puddle will try again after the reset on 6 Dec at 02:00 UTC." A zone without a British short name is given as its offset, such as "GMT-5". One host timer waits for the earliest due entry, one minute after its reset, with no polling loop. It is armed for every entry the last pass did not read, so one that fell due while a pass ran fires at once. It pauses and drains with host maintenance and closes at shutdown with the coordinator. A due entry whose owner's observations are not settled rides the existing wait poll for at most five minutes, then is refused: "Puddle could not check the session after the reset, so it did not continue it." The five minutes count from the due time or, when later, from the pass that first read the entry, so a daemon back long after a reset still waits them in full. A gap of more than five minutes between two passes, as when the host slept or maintenance paused them, starts the count again. At the due time everything the first decision checks is checked again: the setting, the same placement, account, native conversation and model, the session still `waiting_input` or `exited` at that exact open limit with no stop request and no event of the owner's since, the continue message, the 30 minute guard, the daily cap and the preflight, which now refuses anything it would interrupt, a running turn included. The source's capacity is then read again by the candidate rule (`sourceContinueCapacity`: retention floor, live login, the session's windows and the recent limit rule). Usage read before the stored reset says nothing about it: an account whose kept `/usage` reading, a success or a failure, was read before the reset has it dropped and read again once (`freshAfter`), at the source and at every candidate, and a live report from before the reset is already left out, since its window's reset has passed. When the source has capacity the session continues there with the continue message (`SessionService.continueOnSource`, `continue-source.ts`), under the lifecycle lock: if its agent still runs it is stopped inside the stop queue after the reviewed preflight, then resumed on the same account. No account changes and nothing is adopted, so there is no account switch state, marker or watch. Nothing holds the shown status either, so between the stop and the relaunch the chat shows the session as not running, with Resume, for a few seconds. It records `killed` and `resumed` with `prompt_sha256`, and the chat shows the Resume marker, which folds the message (28.68). A launch refused before it could start resumes the session once more without the message and answers 409 saying so. Otherwise target selection runs again, and a target found is switched to by the normal automatic switch, whose claim replaces the refusal's. A second refusal settles the entry with the normal notice and stores nothing more: one re-decision per limit. The entry is consumed in the same transaction as the last of those checks, before any launch or input intent, and never returns to pending. So an uncertain reply is never retried, a restart fires a due entry that is still valid once, and a consumed entry never. The owner's use cancels a pending entry at once and durably: input to any of the session's terminals other than what the terminal sends on its own, which is device replies, focus reports, colour and mode reports, its version reply and pointer motion (`OwnerActivity`, from the gateway's stdin, `passive-input.ts`), while keystrokes, pastes, clicks and the wheel count, an answer to the agent's prompt, and any session event other than the agent's own (`exited`, `interrupted`, `native_session_end`, `runtime_failed`, `limit_reached`, `session_ref_captured`, `onboarding_notes_updated`), such as a resume, a stop, an archive, a switch by hand or a native switch. A new turn, a changed conversation, model or status and a stop request are read at the due time, as is any event recorded while no daemon listened. A turn added to the native conversation outside Puddle, such as `claude --resume` in the owner's own terminal, is read once then too, from the newest transcript page within the last turn's bounded wait (`transcriptActivity`): a dated record at or after the time the entry was stored cancels it, and a page that cannot say lets the decision go on. Turning `autoContinue` off cancels the profile's entries, and turning it on again revives none. An entry withdrawn without acting (by the owner's use, the setting turned off, or a change or an unreadable session found at the due time) took back a promise the chat's limit banner keeps showing, so while the session still shows that limit one more warning notice says so ("Auto-continue will not continue the session", for example "The session was used after its limit, so Puddle will not continue it after the reset."), and its `auto_continue_reason` replaces the promise in the banner. Nothing is said once the limit no longer shows. The notice has no quieter level than a warning without a wire change, so typing that cancels an entry raises one toast. After the consumption the act loses its authority when the owner types or answers, and a failure then raises no notice. The act's own events are not the owner's. The 30 minute guard counts only switches that ran: `auto_continue_attempts.ran` (migration 058) is set once the migration passed its own review, inside the stop queue or, without an owner, before the stop or the launch (`committed`). A refusal before that, such as `migration_review_changed`, no longer blocks the next limit. Claims written before the migration count as before, and the daily cap still counts every attempt. No wire shape changes.
  **A switch in progress** (28.67). From the moment a switch is decided, by hand or by automatic continue, until the target's owner is bound or the switch ends in any other way, the session service holds the status the session showed at that decision (`SessionService.whileSwitching`, around the lifecycle-locked migration). Session rows and WS `status` messages then carry it as `account_switching`, beside the real status, so the browser can keep the old status colour and activity line through the stop and the launch. The value lives in daemon memory only: a refusal before anything stops, a target launch refused before intent that resumes on the source (`resumeOnSource`), a launch that fails after intent and a target that ends at once (the switch watch) all clear it, and a daemon restart never leaves it set. The start and the end are each announced as a `status` message, and the end is followed by `sessions-changed` for the project, so account labels refresh at once (fix F22). Nothing polls. With a stored model or effort the model fallback may launch once more on the target after an early exit, and the switch watch counts that launch as part of the same switch, so the shown state is kept across it (`sessions/migration/switch-hold.ts`, K4). When the switch ends while the fallback still watches its launch, the status it showed is remembered. The target's exit status then goes out with `account_switching` still set, and if the fallback launches again the hold lasts until the switch watch's verdict on that launch (ready, failed, stopped, archived or past its window) or that launch's failure, refused or unconfirmed, each announced as a `status` message. An exit the fallback leaves alone (the plain failed switch, a deliberate stop, a changed choice, past its two-minute window) ends the hold at once, so it shows `exited` as before. The hold lives in daemon memory with no new event, is cleared at shutdown, never survives a restart and is ignored when read after four minutes (`SWITCH_HOLD_MAX_MS`). A second launch that runs and never waits for input sends no further event, so the switch watch sets one timer at that launch's window, which ends its watch and so the hold, announced like any other end, and is cancelled at every other end (K4 review). Its firing ends the window whatever the wall clock reads, since the timer runs on the monotonic clock and a wall clock stepped back would otherwise keep the watch with no second timer. A pause still holds that end until its release (K6).
  **The limit notification during automatic continue** (28.67). While automatic continue may still act on an owner's open limit (the setting is on, the limit's source is not a plain screen match and the session has another account to continue on), the attention notification of that owner is held unclaimed (`sessions/migration/limit-alert.ts`, `LimitAlerts`). An undecided limit holds it only while the coordinator's own eligibility still lists that exact limit (`AutoContinueStore.isPending`), and only until 30 seconds before the five-minute freshness rule: a turn still wrapping up then gets the plain alert, as before, rather than none. A limit recorded as expired or disabled sends it at once if it is still fresh. A switch in progress holds it at most until the wrap-up bound (`WRAP_UP_MAX_MS`, 30 minutes from the limit), and the freshness rule still applies: a held alert that becomes stale is dropped, never sent late. A switch that worked drops the alert, so the chat's account switch marker is its only trace. While the switch watch still follows the target's start the alert stays held, so a target that ends at once is reported as a failure. The switch's stop of the first owner clears that owner's attention and limit, so the alerts it held are also kept in memory (at most 256): one whose attention is gone is delivered once, with the reason, when its switch then fails or ends at once, and forgotten when the switch worked or the alert passed five minutes. An alert that stops being held and goes out plain (it neared the freshness rule undecided, automatic continue was turned off, the other account left, or the limit it was held under closed or was replaced) is forgotten as it goes, under every limit it was held under, so a refusal or failure decided afterwards never tells the same limit a second time (K4). A pass that maintenance pauses, or a notifier that closes, leaves the held alerts untouched: the pass after the pause tells them, and nothing is told after shutdown. A decision wakes the notifier, so nothing polls for it. A refusal or a failed switch delivers it once, with the reason in place of the preview ("Usage limit reached. Puddle did not move it to another account. <reason>" or "Usage limit reached. <reason>"), and without asking the owner to do what Puddle already does. When the limit's transcript error names its model (The model of a limit, below), the body starts with it instead: "Fable limit reached. Puddle did not move it to another account. No other account is signed in with capacity left for Fable." After a restart the reason's wording is gone and the outcome alone gives a fixed sentence, which names no model. Automatic continue off, or no other account to move to, sends the notification at once as before. Claim before emit is unchanged, so a restart never sends one twice, and desktop, browser and encrypted push alerts get the same text.
  **The continue message in the chat** (28.67). The switch records `migrated` before the target's launch, after the account moved, so the chat's marker comes before the first record the target writes. Its payload adds `prompt_sha256`, the SHA-256 hex digest of the trimmed continue message, never its text. When the switch ends with the session back on its own account it records `migration_withdrawn` naming that event, and the transcript page leaves out both. The page's `account_switch` marker carries the digest as `continue_sha256`. A failed switch (below) names its `migrated` event in its `switch_failed` payload (`migrated`, an integer id), and the page then drops the digest from that marker while keeping the marker itself: the account did change, but the chat did not continue, so a continue message the target wrote before it ended shows as an ordinary message with no reply after it (K4). The lookup reads only the integer ids of the page's own `migrated` rows (`EventStore.namedBy`) and changes neither which events a page lists nor its fifty-event limit. Recording `switch_failed` tells a followed chat to pull, like the marker types. The explicit Resume that sends a continue message a failed switch kept records its `resumed` event with the same `prompt_sha256` (28.68), since Claude writes that message after the Resume's own marker. The page's `resumed` marker then carries `continue_sha256`. An ordinary Resume records none.

  **A switch that does not start.** The launcher counts a new owner whose agent already ended as launched, so every switch's launch on the target is watched (`sessions/migration/switch-watch.ts`, `SwitchWatch`, continuity fixes F3 and F18). First readiness is the session's first `waiting_input`: Claude's Stop or idle Notification hook, or its idle composer on screen. A `running` status is not readiness, since before the first hook it means only that the agent wrote output, and a target that cannot start writes its error too. A target whose session reaches `exited`, with its owner's binding `exited` or `failed`, before that and within two minutes of the launch (`SWITCH_WATCH_WINDOW_MS`) is a failed switch. Only an exit counts, so a target still loading a long conversation when the window ends is never called failed. A failed switch records `switch_failed` (reason `exited_before_ready`, both account ids, whether a message was kept and, from K4, the id of the switch's `migrated` marker as `migrated`) and raises one warning notice naming the session and both accounts, which says that it ended right after it started and to choose Resume to try the target again or Continue on the first account. Automatic continue records the limit's attempt as `failed`, not `switched`, and raises no notice of its own. Nothing is launched again by itself. The session stays `exited` on the target account. The switch's continue message, when it had one, is kept once on the session (`sessions.continue_pending`, migration 057, never on the wire) only when the conversation's transcript shows no record written since the switch's launch (`sessions/migration/activity.ts`: the newest page of 16 entries, read once per failed switch within the last turn's bounded wait). A prompt Claude submitted, or a message the owner typed in the target, is such a record, so neither is ever sent a second time. A transcript that cannot say, or a session launched again before the answer, keeps nothing, and the notice then says the message was not kept and to send it again if Claude did not answer it. A later failed switch replaces a kept message. The explicit Resume (`POST /api/sessions/:id/resume`) sends it as the launch prompt in place of the interruption note and consumes it with a compare-and-clear after every check that can refuse the launch (the caller's guard, the provider's runtime protocol, the creation check and the launcher's own checks) and just before durable launch intent: a lost or uncertain reply after that never sends it again, and a launch refused before that point keeps it. That point reads the kept message again, and an explicit Resume that chose its prompt before a message was kept is refused with `session_changed`, so the next Resume sends it. Every other launch of the session (boot auto-resume, a later switch, which counts the kept message as an unanswered turn when the transcript cannot say (Continue prompt, above), the model fallback, a runtime restart, a huddle resume) drops it at the same point, and so does archiving. With a stored model or effort the model fallback (Model and effort, below) acts first on an early exit and launches once more on the target. The watch follows that launch in the same switch, the fallback's own notice waits for its verdict, and when it also ends at once (or is refused) the failed-switch notice is the only one and adds that it was tried again without the stored model and effort, which are now cleared. A launch error is not proof that nothing started, since the launcher keeps an unconfirmed launch's intent. So a refused second launch keeps the message only when the session is still `exited` on the target and the selected owner is still the first launch's, which ended (durable intent selects a new owner, and so does a Resume that launched meanwhile). Otherwise the failure is still recorded, with `kept_message: false`, and the notice says the switch may not have started, without saying the session is not running there (K4). That notice is given only when the running launch can be the fallback's own: its launch reached the launcher's guard, and no other launch selected an owner after it failed. A Resume by the owner that started the session first, or while the transcript was read, gets no notice (K4 review). A native switch to another conversation before readiness and within one minute of the launch (`NEW_CONVERSATION_WINDOW_MS`) means `--resume` did not keep the conversation. It is recorded as `switch_failed` with reason `new_conversation` and one warning that says the chat continues in a new conversation file shown as its own session, keeps no message (the new conversation may have received it) and changes none of the native switch bookkeeping. The target launches only on positive evidence that the source's process ended: the switch's launch guard requires the source binding `exited`, which the reconciler records only from the owner's final state with every terminal ended, and a `failed` or live binding launches nothing on either account. The watch is held in memory, with one timer only for the model fallback's second launch (above), looks again on status events, reconciler changes and native switches, acts at most once per switch, holds its decisions and every write during host maintenance and ends with the daemon. A daemon restart inside the window forgets it: the switch then stays recorded as it was, with no notice and no kept message, since a restarted daemon cannot tell whether the target was ready while it was away. Assumed about Claude Code 2.1.303 and not yet seen on a real account: that a target which cannot start (signed out, a trust dialog it leaves, a refused flag) ends within seconds, that a healthy resume reaches its idle composer or a turn hook before any exit, that a readiness lasting less than one reconcile pass before an exit never happens to a healthy target, since status events are coalesced, and that Claude writes a submitted prompt to the transcript as it submits it while a target that cannot start writes nothing there.

  **Migration preflight.** `GET /api/sessions/:id/migrate/preflight` (protocol 28.42, `sessions/migration/preflight.ts`) says what a migration would interrupt before anything stops. `busy` is true while a turn runs (status `running`), and subagents run inside the agent process, so they show only through it. `processes` lists every descendant of the owner's live terminals, the agent terminal and extra shells alike, because a stop ends them all and a migration does not recreate extra shells. Each entry has its pid, its terminal, its command, its elapsed seconds and a kind: `mcp` for a configured stdio MCP server (and anything it started), which the agent starts again on the other account, or `process` for anything else. The MCP servers come from the optional adapter hook `mcpServerCommands(account, worktree)`. Claude's reads the account's user and local scope servers from `.claude.json` (never through a link) and the project's `.mcp.json` (through a link only to a file inside the worktree), each opened once and read from that handle within its size bound, and returns commands and arguments only. A command line matches a server when it ends with the configured arguments, and with fewer than two arguments the executable's name must appear too. A missed server is listed as `process`, which fails closed. The profile's shared `mcp.json` is not read: its servers reach `.claude.json` only while no session runs on the account, so a running agent started only servers that file already named. Puddle's own hook dispatcher and helpers are left out, a Windows status line run as an encoded PowerShell command included, whether the payload is PowerShell's own command line or the shell's that started it. A command line can carry credentials, so the reply never holds one as it ran. An `mcp` entry shows only its executable's name. A `process` entry has the values of credential-like flags (a name containing token, secret, password, key, auth or credential, such as `--api-key`), of `NAME=value` assignments with such a name, of an `Authorization:` header or `Bearer` and the userinfo of a URL (`scheme://user:pass@`) replaced by `[redacted]`, and is then cut to 200 characters. The fingerprint hashes the full unredacted command. The optional adapter hook `shellWrapper(command)` names the agent's own shell around a command it runs (K15). Claude's is a bash, zsh or sh run with `-c` whose script starts by sourcing `shell-snapshots/snapshot-*.sh`, which bash may fork once more before the command starts. A wrapper is left out of the list when a process below it that is not a wrapper is listed (the command it runs), and so is a wrapper just below another wrapper (its fork), so each command is one row and a chain of wrappers alone shows once, at its top. This changes only the rows shown and `omitted`: the fingerprint still binds every row, and nothing more is read. At most 64 entries are listed and `omitted` counts the rest. The list comes from one snapshot of the host's processes, taken after the owner's state was read: `ps` on Linux and macOS, and on Windows a fresh read of the shared hidden `Win32_Process` worker (`sessions/migration/windows-processes.ts`), never a PowerShell of its own, bounded at 47 s: the worker answers one query at a time and bounds each at 8 s from the moment it is written to a ready worker, a new worker may take up to 30 s to start (Windows was seen to stall a programme's start for up to 16 s), and a fresh read may first wait for another caller's query. On Windows a pid is soon reused and an orphan is never re-parented, so a child created before its recorded parent is not followed, and a terminal's root counts only when its creation time is known and no later than the moment the owner was asked for its state (taken before the request is sent, by the dialog's read and inside the stop queue alike). Windows never re-parents an orphan either, and the stop ends everything attached to a terminal's console (never a GUI programme nor what one started), so a background server whose launcher exited (`cmd /c start /b`, `npm run dev &` in a shell that then ended) is below no root. So before the table the daemon asks a ConPTY helper of its own (`puddle-conpty.exe`, `sessions/migration/windows-consoles.ts`) for each live root's console. It is not the helper that holds the daemon's PTYs and own-console stops, since an owner's console can close while a helper is attached to it, which ends that helper, and an owner's stop may end it too: only the read is lost then, and the check falls back. The first check starts it and it exits a minute after its last read, or with the daemon. A read it answers too late is released once it gets to it. The helper holds the root while it runs and was created no later than the owner was asked, and the headless console host the root's owner created for it, then reads that console's own list through the root, attaching for a moment without reading input, writing output, setting a title or sending a control event. The members a stop would end (the same rule as the teardown's, the root aside) are walked with their descendants and listed under that terminal, by name, however their launcher ended. A member missing from the table, which is read after the consoles, has exited and is left out. A member whose row has no creation time, or another one than the helper holds (a CIM time can be an hour off across a daylight saving change, or the pid has been reused), is listed by its pid and the helper's creation time as `(command could not be read)`, with nothing walked below it, so the review never leaves out what the stop ends. A process elsewhere on the machine is never a reason to refuse. Descendants below a root that are not on its console (a hidden child in a console of its own, a GUI programme) are still listed, since the table cannot tell which of them end with their launcher. A root that has exited, or whose pid names a later process, answers `inspection_failed`. Only when the helper cannot tell a console (it cannot start, does not answer within its 5 s bound per request, is an executable built before this request, or a root runs in no headless host of its owner's) does the table decide alone: the snapshot then fails closed with `inspection_failed` when any process created since the earliest live terminal root has lost its parent, or has a parent whose pid now names a younger process, unless it is a GUI programme (its image's PE subsystem) or Puddle's own helper. An image Windows withholds counts, and more than 16 such processes refuse without reading their images. Such a process is never listed as the session's. Console hosts (`conhost.exe`, `OpenConsole.exe` and `puddle-conpty.exe`) are not listed, and a command line Windows withholds is shown as the image name. An agent started from a batch file that is not an npm shim runs below the `cmd.exe /d /s /c "..."` the launch makes for it, so for an agent session whose agent terminal has such a root, one direct child of the root is the agent itself: it is not listed, on the table or on the console, and the walk lists what it started. cmd.exe runs a batch file one line at a time and waits for each command not started with `start`, so the agent is the newest direct child. Older direct children (a helper the batch file started with `start /b` before the agent) are listed with what they started, since the stop ends them too. When the children's creation times cannot tell which is newest (one withheld, or two equal), none is taken for the agent and all are listed. `processes` is null with `runtime_unavailable` when the owner cannot be inspected (or a live session has no independent owner) and with `inspection_failed` when the snapshot fails or passes its bound, or a terminal's root process is missing from it or cannot be shown to be the one the owner reported, or (on Windows, without the helper's reading) an orphan may be on a terminal's console, never an empty list. `unsupported_platform` stays in the schema for hosts before this change, which answered it on win32 for a live session or a bound owner. Detached jobs (`nohup`, `setsid`, tmux) leave the process tree and are not listed, since they survive the stop. Commands are sent to local and SSH clients only: the route is not in the remote allowlist. The `fingerprint` binds the session, the owner's identity and segment, its live terminal generations, `busy`, the reason and the long-lived `process` entries. MCP entries, entries younger than five seconds and Puddle's helpers are left out, so the short-lived children an idle agent starts all the time do not turn a confirmed switch into repeated conflicts. `POST /api/sessions/:id/migrate` takes an optional `expected_preflight`. The migration recomputes the preflight inside the stop review, holding the owner's control queue, and answers 409 `migration_review_changed` without stopping anything when it differs. Without an owner it checks before the legacy stop. Without the field nothing is checked, as before.

  **Preflight in the migration dialog.** On a host with application 28.42 or later, the dialog the session menu's account item opens (`workspace/sessions/migration/MigrateDialog.tsx`) reads a fresh preflight each time it opens and shows it before anything can be sent. It opens at once: a review read in the last five minutes is shown dimmed under "Checking again. Below is the check from <time>." until the fresh one replaces it, and a first opening holds the lines of the shortest review empty under "Checking what switching would interrupt…". Only the review read in this opening enables the confirm, which is shown disabled from the start, and the line then reads "Checked at <time>." A running turn reads "A turn is in progress. Switching interrupts it, including any subagents." Each `process` entry is listed with its command, its terminal and its age. MCP servers are named in one line saying they start again on the target account. Entries past the bound, and a `reason`, are shown as processes that were not checked. When any of these is present the buttons are "Wait", which closes and sends nothing, and "Switch anyway". Otherwise they are "Cancel" and "Move session". Both confirms send the preflight's fingerprint as `expected_preflight`, and the confirm stays disabled while the host version or the preflight is loading, refetching or failed, so nothing is sent without the review the owner saw. A failed version read is not taken for an older host: it shows a warning and a "Refresh" that reads the version again. A 409 `migration_review_changed` leaves the dialog open, says that nothing was stopped and reads the preflight again. The request is never retried. A host before 28.42 gets the previous dialog: no preflight read and no fingerprint. On a host with application 28.66 or later (`MANUAL_CONTINUE_FEATURE` in `workspace/sessions/migration/continue-line.ts`) the dialog says in one quiet line above the check whether the switch will continue the interrupted turn, deciding as the daemon does: with `busy` from the review read in this opening, then `lastTurnState` over the newest transcript page (16 entries, read once per opening, no retry). It does not use `limit_reached_at`, which can come from a plain screen match the daemon never acts on. It reads "The running turn is stopped, so nothing is sent.", "Continues the interrupted turn by sending “<message>”", "The last turn finished, so nothing is sent." or "The continue message is blank, so nothing is sent." On a host with application 28.69 or later (`RUNNING_CONTINUE_FEATURE`, K15) a turn that runs is continued too: when the page ends on a tool call with no result or a reply that stopped to call a tool, or the review says a turn is running and the page cannot settle it, the line reads "The running turn is stopped, then continued on <account> by sending “<message>”", or "The running turn is stopped. The continue message is blank, so nothing is sent." A running status over a page that ends on a reply reads "The last reply finished, so nothing is sent." An older host reads a tool call with no result as "The running turn is stopped, so nothing is sent.", which is what it does. The line holds two lines from the moment the dialog opens, so its height never changes while it is read, and wraps within them rather than truncating, so a touch screen without a tooltip shows it whole. Only a long continue message is clamped at two lines, whole in the tooltip. A message the host's leading-dash check would refuse reads, in the warning colour, "Switching is refused until the continue message is changed in Settings." (the Windows command-line check is not repeated in the browser). The line's room is kept empty while the review, the transcript or the profile settings are read, and stays empty when the transcript cannot say, so the dialog never changes height for it. The line is advice: the daemon decides again inside its lock when the switch is sent.

  **Continue capacity** (28.71, K19). `GET /api/sessions/:id/continue-capacity` (`sessions/migration/capacity.ts`) answers, for every other account of the session's profile and agent, its capacity for the session's model by the target selection rule (above): the same windows, the same stored model and the same fail-closed cases, with the query's `limit_model` in the place of the limit's own model. It starts no login check and never waits for a `/usage` probe. It counts the status line's fresh windows and the usage reader's kept `/usage` windows while they are current (`accountUsageReads`, five minutes). Where the adapter places windows in families, the status line alone never answers, since it holds no model window: an account without a current reading has capacity null (K19 review). A stale reading starts that reader's one background refresh per account, as any usage read does, and the account change event that follows makes the browser ask again. An account whose stored login flag is off, whose adapter hook throws or with no window that counts has capacity null too. Remote leases are refused it.

  **Capacity in the migration dialog.** On a host with application 28.44 or later, the dialog says how much capacity the target has left in its tightest usage window, rounded down, or that it is unknown, from the profile parity report for the target's agent. It never reads that report, which starts the agent for every account. It uses the report only when the cache holds one read under a minute ago and not marked stale since by a login, an account change or a profile settings change. Otherwise it shows no capacity line. A target the scrubbed login check finds without a subscription login reads "<account> is not logged in to a subscription. Log it in under Settings → Accounts." in the warning colour. This line never gates the confirm.

  **Permission prompts in the migration dialog.** For a session that runs without permission prompts (its `skip_permissions`), the dialog says in one line whether that stays so on the target, by the launch's own rule (§11): "Continues without permission prompts." when the target account opted in and the profile gate is open, "Permission prompts return on <account>, which does not skip them." in the warning colour when the target did not opt in, and "Permission prompts return on <account>, since this profile no longer allows skipping them." in the warning colour when it did but the gate is closed. The account's opt-in is known at once, so a target that did not opt in shows the warning from the first frame. While the profile's settings are unread for an opted-in target the line stays empty at its full height. When that read fails the line says, muted, "Could not check whether permission prompts return on <account>." in the same row. A session with prompts shows no line and reads nothing for it. The line uses the session and account the page already holds and the profile settings query Settings shares (`features/workspace/sessions/migration/permission-line.ts`). It needs no new field, so it shows on every host version. On a host from 28.76 it keeps two lines whatever it says, and for an agent the agent list marks with `skip_downgrade_check` (or while that list is unread) it asks the preflight with `permissions=1` and waits for `skip_downgrade_refused` before it says prompts return, since such an agent may keep running the conversation with the permissions it saved (Codex 0.154+, K25 review). When the host would refuse the switch, the line says, in the warning colour, "Switching is refused, since <account> does not skip permission prompts and this agent would keep running the conversation without them." (or "since this profile no longer allows skipping permission prompts" for a closed gate), and Move session stays disabled. A failed review says it could not check. Otherwise the line never gates the confirm: a switch by hand still moves the session and turns prompts on, as before.

  **Folder trust in the migration dialog.** On a host with application 28.70 the dialog's preflight read names the target (`?account_id=`), and the reply's `folder_trust` becomes one line (`features/workspace/sessions/migration/folder-trust-line.ts`): "Your answer on <source> that this folder is trusted goes with the chat, so Claude Code does not ask on <target>." for `carried`, "Claude Code on <target> already trusts this folder." for `trusted`, both muted, and "Claude Code will ask on <target> whether to trust this folder, and the chat waits in the terminal until it is answered." in the warning colour for `asks`. Only a Claude Code session has the line, decided from the session's agent before any read, so a session of another agent reserves no room and the dialog never shrinks. For a Claude Code session the line holds two lines' room, empty, from the first frame until a review is held (a kept review from the last opening for the same target counts), and keeps that room empty when the reply has no `folder_trust` (the host could not say), so the dialog never grows or shrinks when it answers and never waits for a read of its own. An older host shows no line. The source's label comes from the account list the menu was opened from, "the current account" while it is unread. It never gates the confirm, and the switch reads the answer again when it carries it, so a target that became busy since the review still asks.

  **Shared conversation store (Workstream S).** For agents whose conversations live in per-conversation directories (claude-code: `<config_dir>/projects/<escaped-cwd>/`), puddle adopts each such directory into a per-profile canonical store at `profiles/<id>/sessions/<agent_type>/<store-key>/` the first time it appears on disk (adopt-after-first-write, on the session's first `waiting_input`), leaving an absolute symlink at the original location and **mirroring** the same symlink into every other account of that (profile, agent). The store-key is the basename of the agent's own conversation dir. For claude-code that name is escaped from the folder the session ran in. On 2.1.303 a linked worktree and a subfolder each get their own, and only auto memory sits under the main repository root's name (check 7 in `docs/acceptance/account-switching.md`, a run with no login). 2.1.208 was recorded naming a worktree's dir after the main root, so a canonical dir adopted then may hold several worktrees' conversations. Puddle finds a conversation's dir by its `<ref>.jsonl` and never computes that name. All agent-specific mechanics (where the store dirs are, which files belong to a conversation, which are per-account ancillary state like a claude-code session's `tasks/<id>/` files and the legacy `todos/`) live behind an adapter `conversationShare` hook group; the manager (`ConversationShare`) is agent-agnostic and serialises every filesystem mutation under a `share:<agent>:<profile>` mutex. Creating an account **backfills** it with symlinks to the profile's existing conversations (folding in a real dir an imported config brought along); boot **reconciles** links (repairing missing ones, dropping dangling ones). Folding a real dir into an existing canonical dir loses nothing. The real dir is first moved aside into a private staging dir beside the store root (`profiles/<id>/sessions/.merging/<agent_type>/<label>.<random>/<store-key>/`) and the symlink is created at once, so an agent writing by path lands in the canonical dir while the merge runs. A merge that fails leaves the account linked and its remaining entries in staging, and boot reconcile finishes them. Directories on both sides (`memory/`, `<session>/subagents/`) merge recursively, a byte-identical file is kept once, and when one regular file is a byte prefix of the other (an append-only transcript continued under one account) the longer one keeps the name and the prefix is dropped. Any other collision keeps both, the incoming entry renamed with its account's label (`MEMORY.md` becomes `MEMORY.<label>.md`, then `-2`, `-3` while taken). The adapter may choose that name through the optional `conversationShare.conflictName` hook: claude-code keeps a transcript copy as `<file>.jsonl.<label>.conflict`, and its catalogue and ref recovery read only UUID-named transcripts, so a copy is never listed as a conversation. Symlinks are compared by target and never followed; archiving a session keeps its conversation (archiving is a reversible hide — §4), so an unarchive can resume it; deleting an account removes its config dir — which unlinks its symlinks without following them, leaving the shared store and its siblings intact. Windows links with **directory junctions** instead, which need no privilege (a directory symlink needs Developer Mode or elevation) and are removed the same way without following them: a store dir is replaced only after its junction has been created under a staging name beside it (boot reconcile removes one a crash left), an entry that cannot hold a junction (a network path, for one) keeps its own dir with sharing off for it and the reason logged, a junction refused while the parent is briefly held (EBUSY, EPERM or EACCES, from an antivirus scanner or indexer) is retried on a later pass, and a store dir a live agent holds a file open in is put back as it was and adopted on a later pass. Data is never copied, and link targets compare case-insensitively there. Consequence: after adoption every account of a profile reads the same conversation history through its symlinks. Agent-usage token totals therefore credit each turn to the account that answered it ("Account usage attribution", protocol 28.72), not to every account that can read it. Verified against Claude Code 2.1.209 that `--resume` reads a conversation through a symlinked `projects/<dir>`; the full two-account tier-1 flow is a Task 18 acceptance item.

  **Transcript retention floor.** Claude Code deletes transcripts older than `cleanupPeriodDays` (default 30) at the start of any session, plain `claude -p` included. With the shared store, a sweep from any account deletes the shared copy for every account. So the profile setting `transcriptRetentionDays` (protocol 28.37, default 3650, a whole number from 1 to 36500, synced between machines) is a floor: Puddle raises each account's own value to it when that value is lower, absent or one Claude would refuse, and leaves a higher value alone. Claude 2.1.303 accepts any whole number from 1 upwards and drops the whole `settings.json`, hooks included, when one key is refused, so the value is checked before it is written. The adapter hook `applyTranscriptRetention` owns the agent's setting. The core runs it after the owned-directory check at five points: the pre-launch step of every agent launch (below, a failure refuses the launch); account creation, after `prepareConfigDir` or `importConfigDir` and before `backfillAccount` links the store in (a failure refuses the account and removes its new directory); startup, inside each account's reconcile step after the installers repair a corrupt file and before the login probe; `GET /api/accounts/:id/usage`, before the `claude -p /usage` probe, which is skipped when the floor cannot be confirmed; and a PATCH that changes the setting, for every account of the profile (a failure is logged per account). Lowering the setting never lowers an account's value.

  **Pre-launch apply.** Agent session create, resume, runtime restart and migrate run one pre-launch step (`sessions/pre-launch.ts`) for the account that will launch, before the launch is dispatched to the runtime owner, so the owner reads account files the daemon has finished writing. Create runs it before the worktree and the placement exist, resume before the native ref is resolved, runtime restart before the live owner is stopped (the resume it then runs does not repeat the step), and migrate for the target account before the source owner is stopped. The step raises the transcript retention floor first. When the floor cannot be confirmed on disk (a corrupt or symlinked `settings.json`, or a config dir outside the profiles tree) the launch is refused with 409 `retention_unconfirmed` and nothing changes: no worktree or placement is created, a resumed session keeps its status, a restarted session keeps its running owner, and a migrating session keeps running on its source account. The first run of the agent would otherwise start its own transcript sweep with whatever value the account holds. Then, while `sharedAgentConfig` is on, it applies the profile's shared config to that account. A failed apply never blocks the launch: it is logged by account and raised once as a warning notice naming the error (a path at most). Create raises that notice only after the placement row exists, so profile-scoped viewers receive it and a create that fails later raises none. The apply tells the adapter whether the account is idle (`sessions/account-activity.ts`): true only when no runtime owner in a prepared or running state is bound to the account, including the launching session's own (a runtime restart runs the step while its agent still runs), no other session row on it has a live status, and no agent process Puddle itself started in the account (a login check, a usage probe, a connectors listing, a native job inspection) is still running (`agents/accounts/probes.ts`). The probe check also holds for the pre-launch step's own answer. Adapters keep writes a running agent could race (Claude's MCP servers in `.claude.json`) for an apply where the account is idle. Every other apply (startup, account creation, the routes, turning the setting on) asks the same question for the account just before it applies, under the shared-config mutex, and a check that throws reads as busy. A corrupt `settings.json` makes the floor abort without change. The cost is disk use, since Claude's sweep also clears file history and task lists. Agents without the hook are left alone.

  **Shared profile config.** The profile setting `sharedAgentConfig` (protocol 28.38, default off, synced between machines) gives every account of a profile one agent config. Each agent with the optional `sharedConfig` adapter hooks gets a folder `profiles/<id>/shared/<agent_type>/`, and the agent-agnostic `ProfileSharedConfig` copies its files into every account of that (profile, agent) under a `shared-config:<agent>:<profile>` mutex. For claude-code the folder holds `CLAUDE.md`, copied to `<config_dir>/CLAUDE.md` (a copy, not a link: file symlinks on Windows need extra rights, and a symlinked user `CLAUDE.md` is skipped in Cowork sessions), and the folders `agents/` (user subagents) and `output-styles/`. Each `*.md` directly inside those two folders is copied to the same name under the account's `agents/` or `output-styles/` (category `agents` or `output_styles`, report name `agents/<file>` or `output-styles/<file>`). Hidden names, other extensions and subfolders are left out, and the account's own files in those folders are left alone and reported as extra, so "Make this the shared version" can share one. Turning the setting on creates the folder, creates the empty `agents/`, `output-styles/` and `skills/` folders (an apply also creates any of them that is missing, for a folder made by an older build), seeds `CLAUDE.md` once with the built-in standing rules (exclusive create, so an existing file is never replaced and the file is the owner's from then on) and applies it to every account. Any apply that has to create the folder seeds it too, so a setting stored as on without the turn-on transition (settings sync to an older daemon that later upgrades) still gets the seed. A shared `CLAUDE.md` the owner deletes from an existing folder is not seeded again. It is applied again when an account is created (after `backfillAccount`), at startup in each account's reconcile step (after the retention floor, before the login probe) and before every agent launch on the account ("Pre-launch apply" below). Turning it off leaves the copies in place. Each account keeps a ledger, `puddle-shared.json`, with the sha256 of each settled copy (`files`) and the list of copies whose recorded bytes Puddle itself wrote (`written`). A copy found already equal to the shared file, or one made the shared version by adopt, is recorded but not marked written. A missing copy, or one that still matches the ledger, receives the shared version. A copy that matches neither was changed in that account (for example by Claude's own memory editing) and is left alone and reported as a local change. A write that races the replacement is never discarded: a missing copy is placed with a hard link that fails if a file appeared, and an existing copy is first renamed to a private `.<name>.<random>.puddle-backup`, hashed, and replaced only when it holds the recorded version. Otherwise the backup is moved back, or kept beside a file that took its name, and the item is a local change. When the shared `CLAUDE.md` is gone the account copies stay and are reported as extra: nothing is deleted. When a shared agent or output style is gone, an account copy that still holds the version Puddle wrote is removed and its ledger entry dropped, with the same backup swap, so an edit that lands meanwhile is moved back and kept. A copy changed in the account, or one Puddle did not write, stays and is reported as extra. A ledger entry whose files are gone on both sides is dropped at the next apply, so a copy restored later counts as the account's own. Symlinks are never followed or replaced, on either side, and are reported as a conflict. A symlinked, non-directory or unreadable `agents/` or `output-styles/` folder on either side is one `conflict` item named `agents/` or `output-styles/`, and nothing inside it is read or written. Every directory is checked to lie inside the profiles tree first, a corrupt ledger aborts that account without writing, and a failure is logged by account without failing the request or the boot. Each pass returns names and states (`in_sync`, `missing`, `local_change`, `extra`, `conflict`, `not_checked`, per category) and, from protocol 28.40, the sha256 each side holds after the pass, never file content. Agents without the hooks are left alone. Three routes act on it while the setting is on (protocol 28.39, §6). Apply runs the same pass for every account at once, after the owner edits the shared folder, and reports each account, with a failed account carrying its error and no items. Adopt ("Make this the shared version") copies one account's item over the shared file, records it in that account's ledger and then applies, so every account whose copy still matches its ledger receives it and local changes elsewhere stay. Reset ("Use shared") overwrites one account's item with the shared version even when it is a local change, and records it. Both name an item exactly as a report does, so a request can never name another path, and both replace a file the same race-safe way as an apply: a side that changes meanwhile is kept and the action is refused. They can also carry the digests the owner reviewed (protocol 28.40): a side that no longer holds them is refused before anything is written, so a memory edit a live agent made after the owner looked is never discarded or adopted unseen. A symlink, directory or oversized entry on either side is refused and never followed. A ledger write that fails after a file was replaced is logged rather than refused, since both sides already hold the same bytes and the next apply records them. Skills are links, not copies. Each real directory directly inside the shared `skills/` folder is linked as `<config_dir>/skills/<name>` (category `skills`, report name `skills/<name>`), a plain directory symlink with an absolute target, or a junction on Windows, through the `linkDirectory` helper. The account's `skills/` folder itself is a real directory and is never linked, because Claude writes each account's claude.ai skills into `skills/synced/` and moves removed ones to `skills/.trash/`. Those two names, and hidden names, are never listed or touched on either side. An existing link to the shared skill is in sync. Any other entry with a shared skill's name (the account's own directory, a file, a link elsewhere) is a conflict and stays. The account's own skill directories and links are reported as extra. A link inside the shared `skills/` folder is a conflict and is never linked to. The ledger's `links` field records the target of each link Puddle created. When a shared skill is gone, a recorded link that still points at its recorded target is removed: it is first renamed to a private hidden name and checked, then only the link itself is unlinked, never deleted recursively, so a directory that took its name meanwhile is moved back. A file goes back with a hard link and a symlink is made again, both of which fail when a newer entry took the name, and a directory goes back only while the name is free, so a newer entry is never replaced. An entry that cannot go back stays at its `.<name>.<random>.puddle-backup` name. Each pass unlinks such a backup when it is still a link to a recorded target (a daemon that died mid-removal) and reports any other backup as a conflict. On win32 and darwin names that differ only in case are one entry, as on their usual file systems: a shared skill renamed only in case moves Puddle's link to the new spelling, and two entries on one side whose names differ only in case are a conflict and neither is touched. A recorded link whose target is an older shared path (a moved Puddle home) is replaced with the current one. A link Puddle found in place, or one pointed elsewhere since, is never removed. Deleting an account removes its config dir without following its links, so the shared skill and its files stay. Adopt and reset do not apply to skills. A symlinked, non-directory or unreadable `skills/` folder on either side is one `conflict` item named `skills/`. The settings overlay `shared/claude-code/settings.json`, written by the owner, is merged into each account's `settings.json` by top-level key (category `settings`, report name the key). The ledger's `settings` field records, per key, the sha256 of the value's JSON with object keys sorted and whether Puddle wrote it, so a rewrite with another key order or spacing is not a change. Before it changes `settings.json`, Puddle records each value it is about to write as an unfinished write (`prior`, the entry it replaces). The next pass settles that entry by the account's value: the write landed when the account holds it, and otherwise the replaced entry stands. So a ledger write that fails after the merge is logged rather than refused, and a value Puddle wrote is never later taken for the account's own. A missing value, or one that still matches the ledger, receives the overlay value. An equal value is recorded but not marked written. A value that matches neither was changed in the account and is left alone as a local change. When the overlay drops a key, a value Puddle wrote that still matches the ledger is removed, and any other value stays and is reported as extra. A key gone from both sides has its ledger entry dropped. Keys the account has that neither the overlay nor the ledger names are not listed. The overlay may not carry `hooks` or `statusLine`, which are Puddle's own and name each account's directory, or `cleanupPeriodDays`, which the transcript retention floor owns, or `autoMemoryDirectory`, which each launch sets per repository (below). A value that breaks a rule in `claude-code/settings-rules.ts` is refused too, because Claude 2.1.303 drops the whole file when one key is refused, and a key without a rule passes through unvalidated. A refused overlay, one that is not a JSON object, or a symlinked, oversized or unreadable one writes nothing to any account's settings and is one `conflict` item (the key, or `settings.json`), and the apply route answers 400 before writing anything at all. A corrupt, symlinked or unreadable account `settings.json` (a directory, or one Puddle may not read or replace) is one `conflict` item named `settings.json`, left as it is, and the other categories still sync. A malformed `settings` field in the ledger aborts the account before any category writes, like any corrupt ledger. Puddle's hooks and status line survive every merge because the merge never writes those keys, whichever writer runs first. Adopt and reset do not apply to settings keys yet. User-scope MCP servers are shared the same way, from `shared/claude-code/mcp.json` (`{"mcpServers": {...}}`, written by the owner or by adopt) into the top-level `mcpServers` key of each account's `.claude.json` (category `mcp_servers`, report name the server's name, ledger field `mcpServers`, `claude-code/shared-mcp.ts`). Claude 2.1.303 keeps user-scope servers under that key. Puddle writes the key directly through the safe JSON update and never runs `claude mcp add-json`, which takes the config only as an argument and would put a server's secrets in the process table, nor `claude mcp get` or `list`, which start each server. Every other key of `.claude.json` is kept as it was, in memory only, and never logged, returned or copied. Claude rewrites that file while it runs, so servers are written only when the apply reports the account idle. On a busy account they stay `missing` and the next apply on an idle account writes them, at the latest the pre-launch step of the next launch when no other session runs there. A `.claude.json` that does not exist is never created, since a file holding only `mcpServers` would send the account through Claude's onboarding. Its absence is checked at the read the write itself makes, so a file removed meanwhile is not recreated. A `.claude.json` larger than 16 MiB is not read and is one `conflict` item, because Claude keeps per-project history there and one synchronous read and parse of a larger file would stall the daemon. The ledger rule is the overlay's: a server Puddle wrote is replaced or removed only while it still matches the ledger, a server changed in the account is a local change, and the account's own servers are left alone and listed as extra, unlike settings keys, so the owner can share one. A shared server must be a named JSON object with a non-empty string `command` or `url`. Otherwise, or when `mcp.json` or its `mcpServers` is not a JSON object, the apply route answers 400 `invalid_shared_config` naming the server only, and a pass writes no server and reports one conflict. A corrupt, symlinked or unreadable `.claude.json`, or one whose `mcpServers` is not an object, is one `conflict` item named `.claude.json` and is left unchanged. Adopt ("Make this the shared version", the design's "Add to shared") copies one server of the account into `mcp.json`, keeping every other key there, records it as found and not written in that account's ledger, and applies to every account, writing only the idle ones. It only reads that account's `.claude.json`. Reset is not offered for a server (404), because it would write `.claude.json` while the account may be busy. Reports name servers and carry digests only, never a command, an argument, an environment value or a header.

  **Per-repository shared memory.** While `sharedAgentConfig` is on, every Claude launch and resume reads and writes one auto memory per repository inside the profile's shared folder. The pre-launch step ends with the optional `sharedConfig.launchSettings` adapter hook, under the same mutex and owned-directory check, given the session id, the directory the agent starts in (for a new session, its repository, since its worktree does not exist yet), the shared folder (null while the setting is off), the canonical store root and the retention floor. For claude-code it writes `<config_dir>/puddle-launch/<session-id>.json` holding `autoMemoryDirectory`, set to `profiles/<id>/shared/claude-code/memory/<key>`, and `cleanupPeriodDays`, both checked by `settings-rules.ts` first. Command-line settings outrank user, project and local settings, so `cleanupPeriodDays` is the highest whole number among the profile's floor, the account's `settings.json` and the launch directory's `.claude/settings.json` and `.claude/settings.local.json`, and never lowers a value one of them holds. A value too large to write safely leaves the key out. The account file is read as the floor writer reads it: a symlink or a corrupt file fails the step and keeps the earlier launch file. The file is written to a temporary name and renamed into place. Launch and resume pass it with `--settings <file>` whenever it exists as a regular file in a real folder, in the daemon, in the runtime owner (from the `configDir` launch option) and on each headless turn. Owners from an older runtime release launch without it. `<key>` is Claude's project directory name for the repository: the real path of the main repository root (a linked worktree or a subdirectory maps to it, a directory outside any repository uses its own real path) with every character that is not a letter or digit replaced by `-`. A main working tree is found with `git rev-parse --show-toplevel` when the directory's git dir is the common one (a submodule or a separate git dir included), and as the parent of the common `.git` for a linked worktree. A key longer than 200 characters, where Claude adds a hash Puddle does not reproduce, a bare repository, and a linked worktree whose common git dir is not a main tree's `.git` get no file, and a notice names which of these it is and says memory stays in the conversation store. Only git's own "not a git repository" answer counts as outside a repository. Any other git failure (a timeout, no git binary, a lock or ownership error) fails the step, raises the notice and keeps the earlier launch file, so a worktree never falls back to a key of its own. The first time a key's folder is used, the canonical store's `<key>/memory/` (or, while the store has not adopted the main root's folder, as for a repository whose sessions all ran in linked worktrees on 2.1.303, the launching account's own real `projects/<key>/memory/`) is copied into a private staging folder and renamed into place: a copy, never a move, links left out, and an existing folder is used as it is, so a file Claude wrote there is never overwritten. While the setting is off the step removes the session's file, so no launch carries `--settings` from an earlier one. At startup, after the shared config apply, each account's reconcile runs the optional `sharedConfig.collectLaunchSettings` hook under the same mutex and owned-directory check, whether the setting is on or off. It removes a launch file, or a temporary file a crashed write left, once it is older than an hour and its session row is gone, archived or bound to another account. Only regular files with the names Puddle gives are removed, a symlinked `puddle-launch/` folder is refused, and a session row that cannot be read stops the pass. A resumed session gets a new file from its pre-launch step. A failure here (a symlinked `puddle-launch/` or `memory/` folder, a key Puddle cannot compute) never blocks the launch and is raised as the same warning notice as a failed apply. The file keeps the floor in effect for a Puddle launch even when `settings.json` was raced, but the floor in `settings.json` stays required for the usage probe and for a TUI started outside Puddle. Not yet confirmed on a signed-in account: that `--settings` merges with the account's `settings.json` rather than replacing it, that it honours `autoMemoryDirectory`, and that Claude writes memory there on both accounts.

  Codex, OpenCode, Gemini CLI and Antigravity do **not** use that symlink store (Antigravity holds only one account per host anyway): their state is not a self-contained per-conversation directory (Codex, for example, combines date-bucketed rollouts with account-local indexes). Their account config dirs therefore remain isolated, and same-agent cross-account migration stays unsupported until an adapter can move or share the agent's complete state safely. Puddle's own restart resume uses the exact recorded agent session ref and does not depend on the agent's picker.

- **Tier 2 — different agent (hand-off).** No shared conversation format exists, so the conversation is _summarised, not moved_: a new session is created in the **same worktree** on the target agent/account, seeded with a hand-off prompt built from the source adapter's `exportTranscript` (tail-truncated to 12 000 characters, so recent turns survive), plus `git log --oneline base..HEAD` and `git status` — appended after the truncation so the git context is never what gets cut. On a Windows daemon the briefing is one command-line argument, so it is composed to fit the first-prompt budget (24,000 characters as quoted, with the concurrency note before it, §6 `POST /api/sessions`): the commit and working-tree sections keep their first 4,000 characters each, with a count of the lines dropped, and the transcript tail shrinks by the measured overflow until the whole fits. POSIX daemons compose it exactly as before. Adapters without `exportTranscript` fall back to the session's recorded PTY output, ANSI-stripped; that fallback is core, not per-adapter. Degraded by design — the new agent knows _what happened_, not the old agent's private reasoning (thinking blocks are dropped and tool runs collapse to a count) — but the working tree, branch, and task context carry over completely.

  Implemented as `POST /api/sessions/:id/handoff {account_id}` (§6), which **returns the new session, not the one in the path** — the reason it is a separate endpoint from `/migrate` rather than a same-agent/different-agent branch of it. The new session reuses the source's directory through the existing `join_worktree` path, so no second `git worktree add` happens and the reuse correctly skips onboarding. The source session is **left running and untouched** (an earlier draft of this section said it "remains in its terminal state"; hand-off does not require it to have exited), and the pair is linked by `handed_off_to` / `handed_off_from` event rows rather than a new column.

**Limit detection**: adapters may provide `limitReached` patterns (e.g. Claude Code's usage-limit message). On match, the session is badged in the sidebar and the notification (Phase 8) offers "Continue on…" directly — turning the out-of-credit moment from a dead end into two clicks.

Detection runs inside the independent runtime owner, the daemon observes it, and the session shape carries the result:

- The owner keeps one replaceable limit condition, `{ id, segment_id, observed_at, source }`, beside attention. It reports it as the optional `limit` field of its runtime state (null when it knows of none), sets `limit_events: 1` in its agent state when the adapter has limit patterns, and announces each change with an unjournaled `limit-state` event so the daemon inspects again. Owners from older releases omit the field, and the daemon then records nothing.
- The daemon's reconciler observes the field inside the same transaction as the rest of the owner state, into `runtime_limits` (migration 053). Each new condition id becomes one row with its runtime, session placement, segment, source and observation time. The row whose id the owner no longer reports gets `cleared_at`, and a cleared row is never reopened. At most one row per runtime is open, and 16 cleared rows per runtime are kept. A limit that names another segment than the binding's active one, or comes from a terminal placement, is refused like a mismatched attention condition: the whole state observation is rejected and retried. Retirement applies the owner's final persisted state the same way, so a deliberate stop clears the row and a natural exit keeps it open. A row also stays open when its owner is lost or its final state is not fully persisted, even after a deliberate stop. A consumer must check the runtime binding before acting on a row, not only `cleared_at`.
- `source` is `screen` when `limitReached` matches the ANSI-stripped PTY tail, and `hook` when a native `turn_failed` signal for the current conversation, accepted by the provider control, carries an error that matches `limitFailure`. A screen match can come from model output that prints the phrase, so only `hook` (and a later `status_row`, which nothing produces yet) may drive an automatic switch.
- Stronger evidence replaces the condition with a new id. Weaker evidence never downgrades it.
- New work, a native conversation switch and a deliberate stop clear it. New work is a turn start the provider control accepted for the current conversation, a turn the control starts itself, or a `working` status signal from an agent without turn control. A `working` status inside a turn does not count: Claude sends one on every tool call while its banner says it is wrapping up. Plain output does not clear it either, since a limit screen redraws. A natural exit keeps it. An agent without hook signals keeps a screen condition until it switches conversation or stops.
- Claude Code's patterns (`claude-code/index.ts`) are "Usage limit reached", "You're out of extra usage" and "You've hit your" or "You've reached your" followed by "session", "weekly", "Fable", "Opus", "Sonnet" or "Haiku" and "limit". The last wording was seen on a real account on 2026-12-12 (2.1.303, K19): "You've reached your Fable limit. /model to switch models." refused a Fable turn on an account whose session window was 26% used, and the same session ran on after `/model haiku`.
- **The model of a limit** (28.71, K19). A limit on one model is not a limit on the account. The adapter's optional `usageScopes.limitFamily` reads the model a limit text names (Claude: "You've reached your Fable limit", "You've hit your Opus limit"), and the Claude transcript projection sets the error entry's `limit_model` ("Fable") on a `rate_limit` entry whose text names one. The tail copies it to `last_error.limit_model`. An account limit ("You've hit your weekly limit"), a name the adapter cannot place and every other error carry none. Automatic continue reads it once per limit it decides, from the newest transcript page within the last turn's two second bound, and only when the error is dated no more than five minutes before the owner observed the limit (`sessions/migration/limit-model.ts`). It names the limit in the held notification and checks the stored model against it in target selection (above). Nothing else reads it on the daemon, and the runtime owner's limit condition is unchanged.
- After a clear, only limit text that arrives later can fire again, so the old text still in the 2000-character tail never fires twice. The legacy owner keeps its once-per-detector behaviour and its `limit_reached` event.
- Sessions carry `limit_reached_at` (application 28.41), computed on read in the same query as the rest of the session row. It is the `observed_at` of the open `runtime_limits` row of the owner the placement currently selects, when that row names the placement and the owner's active segment, the owner runs on the session's own account, its binding is `prepared`, `running` or `exited`, no stop was requested and the session is not archived. Interrupted and failed owners never count, because their rows can stay open after a deliberate stop. The field is left out when no limit is known, and older daemons never send it. A plain screen match counts here, because the badge only informs.
- The expanded sidebar row shows a quiet gauge badge in the warning colour with the tooltip "Usage limit reached. Continue on another account from the session menu". When the menu offers no other account of the agent, the tooltip reads only "Usage limit reached". The session menu's account item reads "Continue on…" for every agent session, and its dialog is titled "Continue on <account>?". The browser learns of a change through the existing `sessions-changed` event that follows each reconcile.
- An agent notification for a session at its limit replaces the conversation preview with "Usage limit reached. Choose Continue on… in the session menu to switch accounts." While automatic continue decides the limit the notification is held, and it then says what happened (§5, "The limit notification during automatic continue"). The action is named only when the menu offers it: the session is an agent session that is not archived and has its worktree, and its profile holds another account of the same agent. Otherwise the body is "Usage limit reached." The mobile app has no migration action, so on a phone the text points to the desktop or browser frontend. This rides on the existing attention notification (Claude ends its limited turn and waits for input), so no notification is sent for the limit on its own, and desktop, browser and encrypted push alerts get the same text. Clicking it opens the session as before.
- Claude Code: `limitReached` matches `Usage limit reached`, `out of extra usage` and `You've hit your session, weekly, Opus or Sonnet limit`. `limitFailure` matches those and `rate_limit`, the `StopFailure` error value. These were read from the strings in the 2.1.303 binary, not seen on a real limit screen. A transient 429 also reports `rate_limit`.

### Chat transcript projection

Chat mode (design in `docs/roadmap/chat-mode.md`) reads the transcript an agent writes. It is built in steps. `GET /api/sessions/:id/transcript` (protocol 28.45, §6) serves pages to local and SSH clients, and nothing sends transcript changes over WS yet.

- **Reading lines.** `sessions/transcript/lines.ts` reads complete lines by byte offset, at most 8 MiB and 4096 lines per call, and `bounded-json.ts` keeps lines over 64 KiB bounded: strings cut to 16 KiB with their exact size, arrays to 256 items, depth to 64 and the record to 256 KiB. Lines over 8 MiB are reported by size only. A cut string or array leaves a marker in its place. Once the record budget is spent, later values are left out unmarked, and the line says so (`omitted`), except short scalars (strings of at most 256 bytes, numbers, booleans and null) that are members of the record or of an object directly inside it, which a separate 16 KiB reserve keeps whole. Claude writes `uuid` after `message`, so a heavy tool result keeps its links. A caller can ask for the hash of the bytes before each line boundary, taken from the same reads as the line. Nothing quotes file content in an error.
- **Entries.** `packages/shared/src/api/agents/transcript.ts` defines the entry union: `message` (text, thinking and image parts), `tool_call`, `tool_result`, `command`, `marker`, `error`, `notice`, `unknown` and `oversized`. Every string has a bound (`TRANSCRIPT_LIMITS`). An entry never carries raw tool input or output, image or document data, thinking signatures, request or account ids, working directories or Git branches. An entry of a kind the reader does not know parses as `unknown`, so a newer daemon degrades in an older browser. They are part of the protocol since 28.45, inside `transcriptPageSchema`. Since 28.48 a `tool_result` carries an optional `gap`, true when text between its `head` and `tail` was left out, a `command` an optional `output_cut` and a `compact_summary` marker an optional `detail_cut`, true when the output or summary is only its head.
- **Claude projection.** `agents/claude-code/transcript/project.ts` turns one bounded line into zero or more entries plus a label for each hidden record or block. Slash commands project as `command` even when written with `isMeta`. Bash mode input (`<bash-input>`) projects as a command named `!` with the command as its args, and its `<bash-stdout>` and `<bash-stderr>` output as a nameless command. Housekeeping record types, other `isMeta` records, system reminders, command caveats, attachments other than `queued_command`, stop hook summaries and informational system records are hidden and labelled, and `frame-link` is hidden under its own label until its meaning is known. The housekeeping types and hidden system subtypes are named allow lists in `records.ts` (`CLAUDE_HOUSEKEEPING_TYPES`, `CLAUDE_HIDDEN_SYSTEM_SUBTYPES`). They include the `permission-mode` record and the `system` record of subtype `turn_duration` that Claude Code 2.1.303 writes after every turn, so the chat counts them once in its hidden records note instead of showing two rows per turn. Unknown record, block and system types project as `unknown`, a name close to a listed one included. A `queued_command` prompt written as a list of blocks keeps the text of its text blocks and labels the others (`queued:image`, `queued:block`), and a prompt that is neither a string nor a list projects as `unknown`. A background task's `<task-notification>`, written as user text or queued while Claude was busy, projects as a `task` notice in plain words (`task-notice.ts`): its first line is the task's `<summary>`, else the text itself when it holds no tag, else a fixed line for its `<status>` ("Background task finished", "Background task failed", "Background task stopped", or "Background task" and another plain status word). The task's `<result>` follows on the next lines. Its id, output file and usage are never shown, and an element the reader cut before its end tag keeps only the text before the next `<`, so no tag reaches the chat. A line or result shown only in part, cut by the 1 KiB notice bound or by the reader before its end tag, ends in "…", so a long subagent result never reads as whole. A tool call carries a 2 KiB input preview, a one-line summary and `input_sha256`, the SHA-256 of the input serialised with sorted keys (`claude-code/sorted-key-sha256.ts`), computed only when the line was parsed whole. A tool result carries a 4 KiB head, a 1 KiB tail, its size and counts of images, references, documents and unknown items. It is marked `cut` when the reader cut its text, left items out of its list or dropped values from its record unmarked. A cut result has no tail and its size is a lower bound. A record with unmarked omissions also gets the hidden label `record:cut` and its last message text is marked cut, and each list of blocks the reader cut adds `block:cut`, so nothing reads as complete when it is not. From the structured `toolUseResult` only `interrupted` and `agentId` are read. Two records Claude Code writes itself are read by their shape (`synthetic.ts`, K20, from the strings of the 2.1.303 binary, not run). A result record whose `toolDenialKind` is `interrupted`, the result Claude Code adds for a call a stopped process left open when the next one starts, is marked `interrupted`. Its placeholder reply, an assistant record that is not an API error, whose model is `<synthetic>` and whose only text is "No response requested.", is hidden under the label `assistant:synthetic`, since Claude Code's own terminal draws nothing for it. The same words from any other model, with other text beside them, or on an API error row still show. `records.ts` also gives the chain fields the active-chain walk uses and the leaf a `last-prompt` record names.
- **Pages.** `sessions/transcript/pages.ts` builds one page of a transcript from an adapter's `chatTranscript` hook, which locates the file without blocking, projects lines and gives each record's chain fields and the leaf a record names. With no cursor it is the newest page. `before` builds backwards from a cursor and `after` reads forwards from one, including the cursor's line. Entries are oldest first and a page holds whole lines: at most `limit` entries (1 to 200, default 50) unless one line yields more, and a reply of at most 256 KiB. A line whose entries alone break those bounds becomes one `oversized` entry. A page scans at most 8 MiB backwards and reads at most 8 MiB of lines, and yields between lines. An unfinished last line is left out until it ends. When the file ends in an unfinished line too long to find the start of within the scan budget, the newest page is empty and `pending`, with null cursors, and the caller asks again later. Cursor hashes must agree with the hashes the line reads took, or the page is built again (three tries, then `cursor_stale`), so a cursor never names bytes other than the ones its entries came from. Entry sizes are measured with a cursor as long as the longest real one, and `chain` is held to 12 KiB, so the reply bound holds. The reply carries the entries, `older` and `newer` cursors, the leaf, the page's chain uuids, hidden counts by label, record versions newer than the checked one (at most 8), the tail and `rebranch`.
- **Cursors.** `sessions/transcript/cursor.ts`: opaque base64url of at most 1 KiB holding the conversation ref, the subagent id or null, a byte offset and 16 hex of SHA-256 over the 256 bytes before it. On use the offset must lie within the file after a `\n` and the hash must match, else the cursor is stale. No daemon state or file identity is involved, so a cursor survives another account's link to the same file, a daemon restart and the shared store replacing the file with a longer copy that extends it. Optional fields resume inside a line over 8 MiB (`i`), resume a backward scan that ran out of budget (`s`), and carry up to 32 known chain records as 12 hex of SHA-256 over each uuid (`w`). Every entry carries the cursor of its line.
- **Active chain.** `sessions/transcript/chain.ts`. The leaf is the uuid the newest `last-prompt` names when that record is on the page, else the newest non-sidechain record. Walking back from the leaf, each record on the chain adds its parent, or its `logicalParentUuid` at a compaction boundary. A tool result, an attachment or a later block of a response on the chain also joins when its parent is on the chain, so parallel calls stay on it. Records after the leaf join when they extend the chain. Other records are `branch: true` when their parent is known and `branch: null` when it lies outside the page. When the walk stops at a line that may be a chain record whose link could not be read (a line over 8 MiB, a malformed line, or a record that lost values to the budget and gave no link), records older than that line are `branch: null`, and older pages do not continue the walk. A forward page extends from the chain records its cursor carries. A user record whose parent is not the newest chain record, or a second user or assistant child of one record, sets `rebranch` and is left `branch: null`. A page restored from an entry's cursor has no carried chain, so its entries are `branch: null` and it never sets `rebranch`. The rewind rules are unconfirmed until a real rewind is seen.
- **Tail.** `sessions/transcript/tail.ts`, on the newest page and on a forward page that reaches the end: the kind and time of the newest entry, up to 8 calls with no result among the newest 32 records that yield entries, and the newest error when no assistant message follows it. Older pages carry no tail.
- **Follower.** `sessions/transcript/follower.ts` notices appends, truncation, replacement and moves of a session's transcript. The daemon composes one `TranscriptFollowers` beside the transcript service, used by the WS transcript subscriptions (28.47, §6), and disposes it on shutdown after the catalogue. A status change of a followed session wakes its follower, so a session that starts running is polled at once (no sooner than 100 ms after the last pass), not after its 3 s idle interval. `TranscriptFollowers` holds at most 64 followers, one per session, reference counted, and the last release disposes one. A follower reads only what `TranscriptService.locate` returns, the same guard and file identity a page uses. A `stat` poll is the truth: every 500 ms while the session is starting or running, every 3 s otherwise and never without subscribers. A directory watch is only a hint for an early pass, no sooner than 100 ms after the last pass started, so a burst of writes costs one pass. The watch closes with the last subscriber, and win32 polls only (fact R22). A failed `stat` or another device and inode finds the file again, as do a session or migration change (`refresh`) and every 30 s. Another account's link to the same file, or a longer copy that keeps the 256 bytes before the followed end (the shared store's merge), goes on without a reset. Growth is read forwards from the end of the complete lines after checking those 256 bytes, and gives one `changed` with the new end. A write without a newline gives nothing. A shrink gives `reset` with `truncated`, a failed check or another file `replaced`, and a transcript that can no longer be found `missing`, after which it is looked for again with a delay that doubles up to 30 s. A failed read backs off the same way, and the first pass that follows the file again returns to the normal interval. A transcript that appears after the follower started gives `changed`. Continuity across switches (chat mode C12, `sessions/transcript/continuity.ts`): when a followed session's `native_switched_to`, `native_switched_away`, `migrated` or `resumed` row is recorded (`EventStore.onRecord`, run in a microtask after the recording transaction, at most once per session per tick), its follower gives `marked`, which the gateway sends as `transcript-changed`, and finds the file again on its next pass. So the old placement of a `/clear` shows its `switched_to` marker live although its file did not grow, and a migrated session follows its file through the new account's link. A `sessions-changed` of a project (from the session service or the catalogue) rechecks that project's followed sessions, so a transcript that appears after its follower started is found within a second instead of after the backoff. A mark, or a recheck of a followed file, brings the next pass forward no sooner than 100 ms after the last one, like a watch hint. A recheck of a missing file waits until a second after the last lookup, because without a known path a lookup lists the account's projects folder. Both keep the backoff of later passes. A ring of the newest complete lines, at most 200 lines and 256 KiB, answers an `after` page without reading the file whenever the cursor's 256 hashed bytes lie in the ring, and gives the tail when the ring holds the 128 lines a page's own tail read looks at or starts at the beginning of the file. Anything else returns nothing and the caller reads the file. A pass reads at most 256 KiB of growth plus 256 bytes, otherwise the newest 256 KiB, and a file ending in an unfinished line with no newline in that window costs one bounded backward scan of 8 MiB per size. Errors are logged by name only.
- **Lookup.** Claude's asynchronous `locateClaudeTranscript` shares one path cache with the synchronous title and activity lookups, and the attention preview uses it and the same "text of a message's content" helper the chat uses.
- **Service.** `sessions/transcript/service.ts` builds one page for a session. Only agent sessions whose adapter has the `chatTranscript` hook are served, others are `transcript_unsupported`. A session with no conversation ref, no account or no file is `transcript_unavailable`. The located file's real path must lie under the real `profilesDir` and still carry the name the hook's `transcriptName` gives it (`<ref>.jsonl` for Claude), so a link that leaves the profiles folder (such as one into `~/.claude`) or points at another file is refused as `transcript_unavailable`. Every read passes the checked file's device and inode, and a file swapped in between is checked once more. Cursor errors map to `transcript_cursor_stale` and `transcript_cursor_invalid`, a bad query to `transcript_invalid_request`. At most 4 pages are built at once and 32 wait, then `transcript_busy`. Errors carry fixed wording only, and any other failure while a page is built is `transcript_unavailable` with only the error's name logged. Each page adds `events`: at most 50 of the placement's `native_switched_to`, `native_switched_away`, `migrated` and `resumed` audit rows (a `migrated` row that a later `migration_withdrawn` row names is left out, with that row, before the limit applies, so a page holds as many markers as there are up to it, and a `migrated` row with a valid `prompt_sha256` gives its marker `continue_sha256`, 28.67, as a `resumed` row with one does, 28.68), from `EventStore.listTypes`, as `switched_from`, `switched_to` (with the cause), `account_switch` (with both accounts' labels looked up at read time, null for a deleted one) and `resumed`, with no account, session or conversation ids. A page takes events from its earliest entry on, or from the start when it reaches the start of the file, and keeps the newest 50 when it reaches the end, otherwise the oldest 50. An `after` page that reaches the end takes the newest 50 with no lower bound (C12), because a switch, migration or resume recorded since the browser's last page may be older than the lines appended after it, or come with no new line at all. The browser drops events from before the first entry of its window while older entries exist. Overlapping windows share an event's row number so the browser drops duplicates. The newest page adds `conflict_copies`, the labels of up to 8 conflict copies beside the file, read by name only through the hook's `conflictCopyLabel` (for Claude `<ref>.jsonl.<label>.conflict`, where a label is up to 64 characters plus the `-2`, `-3` the merge adds), and `conflict_copies_truncated` when more were found or the folder had more than 16,384 entries. A label the shared `transcriptConflictLabelSchema` would refuse (empty, over 71 characters or with a control character) is left out, so one odd name never invalidates a page. The shared schema bounds labels generically and the adapter owns their form. The page builder leaves room in the 256 KiB reply for 50 events and 8 labels escaped at worst (`PAGE_LIMITS.serviceBytes`, about 66 KiB), so no event is ever dropped to fit. A reply over the bound would be a bug in that sum and is refused as `transcript_unavailable` rather than trimmed. An `after` page is first asked of the session's live follower, whose ring gives exactly what the file would, built from bytes it read through the same guard. The service adds events as for any page. A ring page of another conversation, or none, leaves the request to the file.
- **Subagents** (28.49, chat mode C18). With `agent` the service pages a subagent's own conversation instead of the session's. The id is the one the launching call's result carries (`tool_result.agent_id`, 1 to 64 lowercase hex characters). The hook's `subagentPath` places the file beside the checked transcript (for Claude `<ref>/subagents/agent-<hex>.jsonl`) and `subagentName` gives the name its real path must keep. The file's folder must resolve to exactly the folder the hook names beside the real transcript (no link anywhere below the store, so another conversation's `subagents` folder in the same store is refused), the file itself must be no link (its real path sits in that folder), and it must lie under the real `profilesDir`. Anything else, or no file, is `transcript_unavailable`. Reads are bound to its device and inode as for the transcript. Its cursors carry the subagent id, so a cursor of the session's own conversation is `transcript_cursor_invalid` there and the reverse. A subagent page carries no placement events and no conflict copies, and never comes from the follower's ring. Subagent records are all sidechain records, so the chain walk finds no leaf and their entries are `branch: null`. Workflow subagents under `subagents/workflows/` are not served. Where Claude keeps the file and which result key names it follow the desktop-app survey and are unconfirmed on a CLI session (fact R6).
- **Route.** `GET /api/sessions/:id/transcript` (`http/routes/sessions.ts`, protocol 28.45, `agent` since 28.49) parses its query with the shared `transcriptPageQuerySchema` and refuses an unknown or repeated key with 400 `transcript_invalid_request` before the service runs. Service errors map to 404 (`transcript_unsupported`, `transcript_unavailable`), 409 (`transcript_cursor_stale`), 400 (`transcript_cursor_invalid`, `transcript_invalid_request`) and 503 (`transcript_busy`), each with the service's fixed wording. The reply is `transcriptPageSchema`. Remote leases are refused by the connector's route table and by profile access until the reviewed remote package (roadmap chat-mode C33).
- **Checked version.** `CLAUDE_TRANSCRIPT_CHECKED` (`claude-code/transcript/version.ts`) is null: the projection follows a structure-only survey of transcripts the desktop app wrote at 2.1.284 to 2.1.330 and has not been checked against a CLI session. Every record version therefore counts as unchecked.
- **Prompt hooks** (chat mode C21). `agents/claude-code/prompt-hooks.ts` holds a non-blocking helper, `puddle-prompt.mjs`, for Claude's `PermissionRequest` hook. It posts one flat signal (`agentPromptSignalSchema`, a fourth member of the hook signal union) to the runtime owner and never decides: it writes nothing to stdout and always exits 0, so Claude's own dialog stays the authority. `prompt_open` carries the tool name, the sorted-key `input_sha256` and `input_bytes` of the tool input (the same digest as the transcript's `tool_call`, from an exact copy of `sorted-key-sha256.ts`) and a preview of at most 2 KiB in flat string fields: the command cut to 1 KiB for `Bash` and `PowerShell`, paths joined by newlines (1 KiB, with `preview_paths_rest` counting the rest) and their byte lengths for edits (never content), the URL, query or pattern, and key names only for MCP and other tools. `fingerprint` is the first 120 characters of the command, else the first path, else the target, for a later screen check. `PostToolUse`, `PostToolUseFailure` and `PermissionDenied` send `prompt_close` with the tool name, digest and `reason` (`done`, `failed`, `denied`), and the `permission_prompt` notification sends `prompt_notice` with no message text. A subagent's own call (its payload carries `agent_id`) sends its open and close with the tool name, digest and `input_bytes` only, no preview and no fingerprint, marked `subagent: true`, and its notice sends nothing. A background job, a payload over 16 MiB and a run outside Puddle send nothing. The post gives up after 700 ms, so a slow owner delays the dialog little. Tests may raise this through `PUDDLE_PROMPT_HOOK_TIMEOUT_MS`, a whole number of milliseconds up to 10000. The hooks use their own dispatcher, `puddle-prompt-hooks-v1.sh`, which runs an owner's pinned copy only when it exists and never falls back to the account copy. They are written in the same atomic `settings.json` update as the turn hooks, and removed again (only Puddle's groups) when a launch does not get them. A launch gets them only when `CLAUDE_PROMPT_HOOKS_FROM` names a checked version and the account's Claude is at or above it, never on win32, where hook commands still need `/bin/sh`. That gate is null until fact R12 checks that Claude loads a `settings.json` with these events, so no launch installs them yet. The daemon's own `/agent-signal` answers 404, since legacy ownership keeps no prompt state.
- **Owner prompt state** (chat mode C22). `runtime/state/prompt.ts` keeps the one permission prompt the owner believes is open, beside the limit condition: `{ id, segment_id, opened_at, kind, tool_name?, input_sha256?, input_bytes?, preview, fingerprint? }` (`runtimePromptSchema`). The owner mints `id`, because the hook payload names no tool call. `kind` is `permission` for a described request and `notice` for a dialog whose open signal was lost, and `preview` holds the signal's `preview_*` strings without the prefix. A launch resource sets `promptEvents` when its prompt hooks were installed (Claude: when the launch passed the C21 gate). Only then does the owner set `prompt_events: 1` in its agent state, keep prompt state and report it as the optional `prompt` field of its runtime state (null when none is open). Without it every prompt signal is ignored and the owner leaves the `prompt` field out, so a browser must read absence of `prompt_events` or of `prompt` as "unknown", not "none open". Each change is announced with an unjournaled `prompt-state` event, so the daemon inspects again. A prompt signal counts only for the conversation the owner is bound to, except a subagent's open, which counts whatever session id it carries (fact R32), since it can only make prompts unanswerable. The nonce shows only that a signal came from the agent's process tree: every tool process the agent starts inherits it, so any of them can send prompt signals, and the owner never treats one as proof that the hook sent it. A prompt is answerable only while the owner's record is unambiguous, because the screen alone cannot prove which call a dialog belongs to. So an open becomes a `permission` prompt only when nothing is held, its `preview_tool` equals its `tool_name`, and a non-empty fingerprint is the first 120 code points of the field the card shows (the command for Bash and PowerShell, the target for WebFetch and WebSearch, otherwise the first path or else the target). Beside a non-empty fingerprint the preview must also hold exactly the fields the prompt hook sends for that tool: only the command for Bash and PowerShell, only the target for WebFetch and WebSearch, only one path of one line for Read, and never a command or key names for any other tool. An extra field, such as a long path list on a Bash open, could make the card taller than the pane, so its title and the bound line are clipped off the top while Approve stays in view. That equality is of code points, not of the drawn text: outside printable ASCII the card and the terminal can draw equal code points differently, so the screen check answers only a one-line fingerprint of printable ASCII and tabs (below). An open that fails that check, an open that arrives while a prompt or a notice is held, and every subagent open become a `notice` under a new id that keeps only the new call's tool name, digest and size and is held as overlapping. Closes are matched by tool and input digest, and two calls with the same input share a digest, so a close cannot say which of overlapping dialogs are left: no close ends an overlapping notice, and only a turn boundary, a native switch, exit or a stop does. A close ends the record only when it stands for one main-agent open (a `permission` prompt, or the notice it becomes once answered or retired), the close is not a subagent's, and it names the same tool and input digest. After a lost close, an unknown notice or overlapping opens, prompts are therefore answered in the terminal until a turn boundary, or that one call's close, clears the record. A notice opens a generic prompt only when none is open, and no close ends it. A turn signal of the current conversation (`UserPromptSubmit`, `Stop`, `StopFailure`) that the turn control accepts, a native switch, the end of the conversation, the agent's exit, a kill of its terminal, a stop and the loss of exact lifecycle delivery end it. A status signal never does, because it names no hook event: `PreToolUse` and `UserPromptSubmit` both send `working`. The prompt and its preview live in owner memory only. They never reach the journal, logs or audit events, and the owner's `state.json` leaves the field out. Older owners omit both fields. The daemon brings it to sessions as `pending_prompt` (below). Which events Claude sends after an approve, a deny or a long wait is fact R10, unconfirmed.
- **Pending prompt on sessions** (application 28.50, chat mode C23). The reconciler records each owner's reported prompt in memory (`runtime/controller/prompts.ts`), never in SQLite, audit events, logs or notifications, once a reconcile pass has committed and the owner has accepted its placement. A prompt naming a segment other than the owner's active one fails the pass, as a limit does. Any failed pass makes the owner's prompts unknown until a later pass completes, so a stale "none open" never outlives an observation that could not be applied. Session rows carry it as the optional `pending_prompt`, computed on every read of the single GET and the list (`sessionPromptSchema`: the owner's prompt without its segment and screen fingerprint). It shows only while the owner that reported it still serves the placement: the placement selects that owner, the owner's binding is `prepared` or `running` with this session and the same segment active, no stop was requested, and the session is an agent and not archived. Null means that owner reports prompts and none is open. The field is left out when nothing is known: an owner without `prompt_events`, one that omits `prompt`, no live owner, a disconnected or retired owner, or an older daemon. Each change is sent once to status subscribers as WS `agent-prompt` with the same optional `pending_prompt`, including the change to unknown when the owner disconnects, retires, stops reporting prompts or moves to another placement. A message missed while the browser's socket was down is not sent again, so the local web drops every cached `pending_prompt` when the socket closes and reads the sessions again once it reconnects. Remote leases receive neither until roadmap chat-mode C33: profile access drops `agent-prompt` and strips the field from every session row it passes (the list, the single GET, PATCH, the session actions, creation and a project's detail), and the connector drops the message too. The local chat reads an open prompt as the "asking for permission" banner and blocks Send (Working, waiting and limit states, §8). The card that answers it comes with C25.
- **Answer with a screen check** (application 28.51, chat mode C24). `POST /api/sessions/:id/prompt/answer` with `{prompt_id, choice}` answers the open permission prompt with `approve` or `deny`. The session service refuses anything but a live agent placement served by an independent owner with 409 `prompt_unsupported`. The runtime controls send `answer-prompt` once, only to an owner whose agent state has both `prompt_events: 1` and `prompt_answers: 1`, only for the `pending_prompt` the session shows (else `prompt_changed`) and only for a `permission` prompt (a notice is `prompt_unchecked`). The owner checks everything again in its serial request queue. The id must be its open prompt, the agent must be alive and unchanged, and the prompt must have a tool name and a fingerprint. It reads the last 32 rows of the agent terminal's emulator, ending at the bottom of the viewport (including scrollback rows when the terminal is shorter than 32 rows), and asks the adapter's `promptAnswer` hook for the key. The emulator's queue takes the reading after every output byte the owner had already accepted. If any output or resize is accepted after that point, parsed or not, before the digit would be typed, the answer is `prompt_unchecked` and nothing is decided, because the screen read may no longer be the one Claude shows. So is a screen that is being frozen for a native switch. Output still in the kernel or in node-pty cannot be seen. Claude's hook (`agents/claude-code/prompt-dialog.ts`) looks only at a numbered option block at the bottom of the screen, below the dialog's top edge and above at most two footer lines. A fingerprint of 120 code points or more refuses before the screen is read, because the prompt hook cuts it there with no marker and a cut one can only equal a shorter, different command. So does a tool whose dialog title is not pinned (only Bash, PowerShell, Read, WebFetch and WebSearch are). The shown line binds only the command, URL, query or path. The prompt hook sends no fingerprint for a Bash or PowerShell call with any input but `command`, `description` and `timeout`, such as a sandbox or background flag, so the hook's own signal for that call refuses there too. That is a property of the hook, not of the check: a forged open can carry a fingerprint for such a call, and only the exact title match (fact R9, unconfirmed) stops it. A shell's current directory left by an earlier `cd` is not bound either. Write, NotebookEdit, Edit and MultiEdit refuse there and are answered in the terminal, because their dialog shows a path, which does not carry the content being written. So does any fingerprint holding a code point other than printable ASCII (U+0020 to U+007E) or a tab. This allowlist replaced three lists of bad characters, each outrun by the next class the card and the emulator draw differently. It covers the U+FFFD the prompt hook writes for every control character (a carriage return included), because a command with control characters can redraw its own dialog row in the emulator. It covers DEL and the C1 controls, format and other default-ignorable characters (they draw nothing of their own and the emulator keeps them on the cell before), right-to-left letters (the card's bidi rules reorder the text around them, so `>` between two Hebrew letters shows mirrored, while the emulator draws no bidi), no-break and other odd spaces (not shell separators), combining marks, letters of other scripts that look like Latin ones, wide forms and emoji. It covers every line feed too. A command of several lines cannot be told from a shorter command with a description below it, and blank lines before or after the one shown line are dropped by the dialog but stay on the card, where leading ones push that line below the fold of the card's command box. A tab passes only so that the rules that follow decide it. So does a fingerprint ending in a backslash or a backtick, whose meaning may hang on whitespace the screen cannot show. Only spaces and tabs are trimmed at the ends of the line, on both sides. The dialog's top edge must start at the first column, because a command row carries the dialog's inset and an indented edge may be one a command drew after the real top scrolled off. It may not be the first row of the captured screen either: the check reads the last 32 rows (the whole screen on a terminal of exactly 32 rows, part of it on a taller one), and a command row soft-wrapped by the emulator can start that window at the first column. A real dialog whose top sits exactly there refuses as `prompt_unchecked` and is answered in the terminal. The dialog's first line must be exactly the tool's pinned title, with nothing after it. Only a boxed dialog loses side borders. Its top edge must end in a `╮`, and each row must start with `│` under its `╭` and have its last `│` under its `╮` with only spaces after it. Anything else refuses as `prompt_unchecked`. The right border rule is a partial guard only, because a cursor-forward sequence in a command can restore the column. The owner's prompt rules are the real defence. Under a plain rule nothing is removed, so a `|` or `│` ending a command line stays part of the command. Its last non-blank line above the options must be the question: it begins "Do you want to", ends with a question mark and holds no `$`, backtick, bracket, `;`, `&`, `|`, `<` or `>`. The text between the title and the question, without the blank lines at its ends, must be exactly one line and equal the fingerprint, which holds no line feed, with spaces inside it never collapsed. The shown line must sit two columns right of the title, and may not start or end with `|`, `│` or `┃`. A path is matched whole only, never relative to a folder, because which folder Claude measures a relative path from is unconfirmed and may not be the worktree after a `cd`. The options must be numbered 1 to n. A longer command, a second command line or any description between the command and the question never matches, so a dialog with a description is answered in the terminal until fact R9 shows how Claude draws one. Approve picks the option labelled exactly `Yes` and deny the one option starting `No` (two or more refuse), so a "don't ask again" option is never typed. A long command the dialog wraps fails closed. The owner types that digit once as human input, without Enter, and interrupts any automated turn. Before typing it replaces the prompt with a `notice` under a fresh id that keeps only the tool name, digest and size, so the same prompt can never be answered again while Send stays blocked in case the dialog is still up. That call's close, a turn boundary, a native switch or an exit ends the notice. Terminal input written to the agent terminal while a `permission` prompt is open does the same first, in the owner's request queue: input of either source (a key typed in the terminal, a paste, a composer send). An automated turn's input does it too, but its writes come from the turn control's own timers and abort listener, outside that queue. The owner rechecks the prompt id with no await before it types the digit, so neither can race it. The owner's own replies to OSC 10 and 11 colour queries in the agent's output are written straight to the agent terminal and retire nothing. A key typed there may answer the dialog, after which Claude may show the next call's dialog without any signal, so a chat answer for the old id is `prompt_changed`. Another tool's dialog on screen ends the prompt as a notice (`prompt_changed`). Only Claude's idle composer at the bottom counts as no dialog on screen: the first line of its own complete box, whose top and bottom edges start at the first column with their corners in one column, whose rows are bordered in those columns, and below which sit at most two hint lines. A command row, a transcript box or a box half redrawn or not yet closed never counts, and keeps the prompt. The composer is `prompt_not_on_screen`, and it ends the prompt only once it has been open at least 2 seconds, because the hook may arrive before the dialog is drawn. A bottom of the screen the parser cannot read keeps the prompt. So does any edge further up the captured rows (the last 32, with wrapped rows joined) with a non-blank line between it and the dialog's top, whatever that line says, because the nearest edge may then be text that the command or another dialog drew (`prompt_unchecked`). Any other doubt is `prompt_unchecked`. All of these are 409 and typed nothing. A failure inside the owner, a lost reply or an unreadable reply is 502 `prompt_uncertain`, and the answer is never sent again. Every refusal has fixed wording (`runtime/controller/prompt-refusals.ts`). The dialog's layout, its digits and how they arrive through ConPTY are facts R9 and R25, and the 2 second settle waits on fact R8. None is confirmed, and no launch installs prompt hooks yet (C21's gate). Remote leases are refused by profile access and by the connector until C33.

### Model and effort

Each agent session keeps its own model and effort (application 28.53, chat mode C28), so a resume or a move to the other account continues with the same choice.

- **Stored.** `sessions.agent_model` and `sessions.agent_effort` (migration 055), nullable. Null means the agent's own default. A model is a name or alias (`agentModelSchema`: at most 100 letters, digits, `.`, `_`, `[`, `]` and `-`, starting with a letter or digit, so it can never be read as an option). An effort is `low`, `medium`, `high`, `xhigh` or `max`, the levels `claude --help` lists for `--effort` on Claude Code 2.1.303. The session shape carries both only when set. A stored value this build cannot read is left out and never passed on.
- **Chosen at creation.** `POST /api/sessions` takes optional `model` and `effort`. A terminal or an agent whose adapter declares no `launchOptions` is refused with 400 `launch_options_unsupported`, and a selected runtime release without `launchOptions: 1` with 409 `launch_options_unsupported` ("Update the runtime to choose a model or effort"). Both refusals come before anything is created.
- **Changed later** (application 28.54, chat mode C29). `GET /api/sessions/:id/agent-settings` returns `{model, effort, choose, launch_options?}`, where `choose` is `available`, `agent_unsupported` (a terminal, a huddle or an agent without a catalogue, with no catalogue in the reply) or `runtime_outdated` (the selected release lacks `launchOptions: 1`). `PUT` with `{model, effort}` replaces the whole choice, both keys required, null for the agent's default, and returns the same shape. It stores the values, announces `sessions-changed` and never types into the agent, stops it or launches it: the choice reaches the agent on its next launch or resume. It refuses with 400 `launch_options_unsupported` for a session without an agent, and for a choice on an agent without a catalogue, and with 409 `launch_options_unsupported` for any choice while the selected release lacks `launchOptions: 1`. Clearing both is always accepted for an agent session, so a session whose resume is refused for its stored choice can go back to the defaults. Remote leases are refused by profile access and by the connector. A client applies a change to a live session through the existing runtime inspection and restart. The restart reads the stored choice at the moment it launches, and the check on the selected release above refuses it before anything stops. The live owner's own `launch_options: 1` is not checked: the restart replaces that owner with the selected release, which the check covers.
- **Passed on launch.** The session service puts the stored values into `LaunchOpts` on create and in the shared resume spawn that resume, restart, migrate and auto-continue use, read from the row at that moment. The provider launch carries them to the runtime owner, which hands them to the adapter only when the adapter declares a catalogue, and then reports `launch_options: 1` in its agent state. Claude's launch, resume and headless arguments add `--model <value>` and `--effort <value>` as separate arguments before the prompt (`agents/claude-code/launch-options.ts`). They apply to that session only and never change the account's settings, according to the documentation (fact R26, unconfirmed on the binary). A new placement from an in-agent switch inherits the source's choice, since its runtime keeps the arguments it launched with.
- **Selected release, not live owner.** A restart launches the selected runtime release, and an older owner drops unknown launch fields without an error. So the daemon reads `launchOptions: 1` from the selected release's own `RUNTIME_AGENT_CAPABILITIES.json` (`runtime/lifecycle/agent-capabilities.ts`), written at build time by `puddler --agent-capabilities`. A missing, unreadable or mismatched file reads as unsupported. Fixture launches run this build's own owner, and the legacy backend builds arguments in the daemon, so both support it. `freshRefs: 1` (K22) says the release's owner launches a preset-id agent with its `initial_ref` as the native id even when that is not the placement id; a Resume that must start a new conversation (see gemini-cli in §5) needs it, read the same way before anything is written and again for the release the launcher pins, and refuses with 409 `conversation_restart_unsupported` without it. `accountEnv: 1` (K22 review) says the release's owner gives an agent its adapter's current `env()` and takes out its `unsetEnv`. The owner, not the daemon, sets both, so an owner from before K22 would launch Gemini CLI without `GEMINI_FORCE_FILE_STORAGE` (one keychain entry for every account) and with any key it inherited. An agent with a non-empty `unsetEnv` therefore needs it on create, resume, restart and migrate, read the same way before anything is written, again just before the spawn and again for the release the launcher pins (`LaunchOptions.accountEnv`), and refuses with 409 `account_env_unsupported` without it. `providers` (K23) lists the adapter ids the release's owner registers. An agent added after releases began listing them (`runtimeProviderListed`, Antigravity) launches only on a release that names it, because an older owner has no such adapter and would fail at its lookup after the launch intent was written. It is read the same way on create, resume, restart and migrate, again for the release the launcher pins (`LaunchOptions.listedProvider`), and refuses with 409 `agent_runtime_unsupported` without it. The same check runs again on resume, restart, migrate and auto-continue whenever the session has a stored choice, before anything is stopped or written and once more right before the spawn: a selector rolled back to a release without `launchOptions: 1` refuses the launch with 409 `launch_options_unsupported` and never drops the choice.
- **Catalogue.** `GET /api/agents` carries an adapter's `launch_options`. Claude's lists the aliases `opus`, `sonnet` and `haiku` and the six effort levels, from the documentation (fact R27, unconfirmed against `claude --help`). Any other valid model name stays allowed.
- **Migration fallback.** The other account's plan may not offer the model or effort. A migrate or auto-continue resume that carried a choice is watched (`sessions/migration/launch-options.ts`). When the session reaches `exited` before its first `waiting_input`, within two minutes of the launch, on the same account and choice, with the launched owner ended and no stop requested, the session clears its stored choice, records `launch_options_reset` (`{account_id, model, effort}`) and resumes once more on the same account without them. The watch looks again on each status event and on each reconciler change, because an independent owner's binding finishes after the agent's exit already published `exited`, and that finish publishes no second status. The continue message is never sent again: status events are coalesced and `running` means only that the agent wrote output, so the daemon cannot tell whether the first launch delivered it. The warning notice then asks for a message. That launch uses the ordinary resume under the same admission and lifecycle mutex, and never the auto-continue claims, so the migration counts as one switch. The warning notice says the session ended right after it started on the account with the choice, and that it continues on the account default. It does not claim the account refused the choice, since an exit the user caused in the terminal in that window looks the same. If the second launch fails, an error notice says the session could not start again, with fixed wording. In a switch to another account the switch watch (A switch that does not start, above) follows the second launch too: its notice waits until that launch is first ready, and when the launch also ends at once or is refused, the failed-switch warning replaces both of these notices. `waiting_input`, `interrupted`, `archived`, a changed choice or account, or a stop ends the watch without acting, and each watch acts at most once. The watch lives in memory: a daemon restart in between forgets it, and the session then stays as it is. Whether Claude exits or fails its first turn on a model the plan lacks is unconfirmed (fact R30). A first turn that ends in an API error naming the model is not handled here.
- **Remote.** A remote lease cannot set either field on creation until the remote review (C33): the connector refuses a creation body that carries `model` or `effort`, and profile access refuses it again. Remote reads of the lease's own sessions and `GET /api/agents` keep the fields, which name settings, not conversation content.

## 6. API surface

Lifecycle launch resources may expose `AgentControl`: `ready` and
`ask(prompt, signal, outputSchema?)`. The Claude Code, Codex, OpenCode and Gemini
CLI provider folders own interactive and headless launch resources. Antigravity
owns a headless resource but no control (K24): its hooks name the conversation and
its status, but no ask can be matched to its reply, so puddlang and huddle asks
refuse it by name (409 `scripted_turns_unavailable`), even with full native sync,
and no headless session of it can be opened. Interactive is the default: Codex 0.159.0+ uses
its TUI app-server proxy; Claude Code 2.1.300+, OpenCode 1.18.10+ and Gemini CLI
0.53.1+ use native hooks/plugins with exact prompt hashes/turn markers and bounded
assistant replies. Human input/native switches reject pending hook-driven asks;
busy runtimes and existing drafts reject new asks. Claude/Gemini completion is a
native hook boundary; other user hooks can request further work afterwards.

Headless mode runs the actual CLI's structured non-interactive interface inside
a persistent transcript PTY. The adapter owns flags, account isolation and native
JSON parsing; shared `agents/headless/` owns transport, bounds and process cleanup.
Each ask resumes the exact recorded native conversation and requires a native
success result plus exit zero. Ctrl+C cancels the active process group. Mode
selection never enables bypass flags. `spawn({mode})` is internal to Puddlang;
ordinary REST session creation stays interactive. Since only a programme asks a
headless session, `create` refuses headless mode for an agent without
`scriptedTurns` (`agent_mode`). Headless launch failures cannot
fall back to a different mode. Fallback interactive runtimes have no Puddlang
control channel. Catalogue discovery stays metadata-only and never binds a
headless runtime. See [the usage guide](docs/puddlang.md) for mode limitations.

All REST endpoints are JSON under `/api`. Request/response shapes live as zod schemas in `packages/shared` and are the single source of truth for both daemon and UI.

```
Storage    GET  /api/storage                 # local/SSH host storage and persistence health
Version    GET  /api/version                 # {version, protocol: {major, minor}} — the handshake endpoint (see Protocol versioning below)
Puddlang   GET  /api/puddlang/:profile/context
           POST /api/puddlang/:profile/runs      # source/input, UUID, accounts/limits; 202 run record
           GET  /api/puddlang/:profile/runs/:id
           GET  /api/puddlang/:profile/runs/:id/events?after=0   # pages of up to 100 events
           POST /api/puddlang/:profile/runs/:id/cancel
                # protocol 24.0; local/SSH only, excluded from remote leases and relay allowlist
           GET  /api/puddlang/:profile/runs/:id/outcomes?after=<operation-id>  # 26.1; bounded metadata
           POST /api/puddlang/:profile/runs/:id/outcomes/:operation          # 26.1; exact read/discard fingerprint
Signal     POST /agent-signal {nonce, state} | {nonce,event,agent_session_ref?,cwd,source,parent_agent_session_ref?,native_title?,native_created_at?,native_updated_at?}
                | {nonce,event,agent_session_ref,turn_id,prompt_hash?,reply?,error?}
                | {nonce,event:prompt_open|prompt_close|prompt_notice,agent_session_ref,tool_name?,input_sha256?,
                   input_bytes?,reason?,preview_*?,fingerprint?}   # chat mode C21, runtime owners only
                # status, lifecycle, bounded turn or prompt side-channel (§4), OUTSIDE /api: no bearer;
                # per-runtime nonce is auth (held by every agent process, not only hooks),
                # 404 on unknown/stale; never proxied by frontends
Profiles   GET  /api/profiles                POST /api/profiles {name, branch_prefix?}   # ids are 10-hex handles, like projects
           PATCH /api/profiles/:id {name?, branch_prefix?}   # rename (display label, UNIQUE → 409) and/or set branch prefix; dirs are id-keyed so a rename touches nothing on disk
           DELETE /api/profiles/:id                  # 409 while sessions are non-archived or puddlang runs are active; cascades rows + removes its dir
                                             # 28.77: then 409 profile_has_history {details: {conversations, archived_chats}} while the profile holds
                                             # agent conversations or archived Claude app chats, unless `?history=delete` (strict query, else 400
                                             # invalid_query). The message names both counts and says confirming needs a newer Puddle. With the
                                             # query: its history import is cancelled and awaited, then its history worker drained, then rows and
                                             # folder go. Counts: the catalogue's row count (or, at 0, at most 1000 store entries of transcript
                                             # files), and the archive manifest header's `chats` (else at most 100000 chat file names), §11.
                                             # `details.partial: true` when a walk stopped at its bound: the counts are a floor ("at least")
                                             # X3: `details.importing: true` while an import is staged, uploading or running (refused too),
                                             # and `partial` when a link or other entry stands where the archive goes. Confirmed: the folder
                                             # is renamed to its sibling profiles/.deleting-<16 hex>-<id> first (409 profile_folder_busy, or
                                             # 507 storage_full, nothing changed, when it cannot be), then rows, then its files removed without
                                             # blocking the daemon. 200 {files_left: true} instead of 204 when some stayed: the next deletion
                                             # or a purge removes them. A row deletion that fails after the move puts the folder back, or
                                             # answers 500 profile_folder_stranded when it cannot: the next deletion puts it back
           GET  /api/profiles/:id/settings   PATCH (profile-scope settings JSON — §11 Settings)
           # PATCH refuses an invalid merged result with 400 invalid_request (28.37); a changed transcriptRetentionDays is applied to every account of the profile (§5)
           # turning sharedAgentConfig on (28.38) seeds profiles/<id>/shared/<agent>/ and copies it into every account before the reply (§5)
           # autoContinue and autoContinueTemplate (28.43, §5 Auto-continue): a sent autoContinueTemplate whose first non-blank character is "-" is refused with 400 invalid_continue_prompt
           # On a Windows host one the launch would refuse (a line break, %, ! or " for an agent that starts through cmd.exe, or past the prompt budget) is refused with the same code and a message naming the reason
           POST /api/profiles/:id/shared-config/apply                              # (28.39) apply the shared folder to every account now → {accounts: [{account_id, agent_type, items: [{category, name, state, changed, account_sha256?, shared_sha256?}], error}]}
           POST /api/profiles/:id/shared-config/adopt {account_id, category, name} # "Make this the shared version": copy that account's item into the shared folder, then apply → same reply, every account
           POST /api/profiles/:id/shared-config/reset {account_id, category, name} # "Use shared": overwrite that account's item with the shared version → same reply, that account only
           # (28.40) adopt and reset also take optional expected_account_sha256 / expected_shared_sha256, the digests the owner reviewed (null: that side had no file);
           # a side that no longer holds its digest is 409 shared_item_changed and nothing is written. Items carry each side's digest after the pass (null: no file, left out: not read)
           # names, states and digests only, never content. 409 shared_config_off while the setting is off. 404 for an account of another profile or an item the agent does not manage.
           # claude-code mcp_servers items (shared MCP servers): adopt copies one server into shared mcp.json, reset answers 404
           # 409 shared_item_absent (nothing to copy from), shared_item_conflict (a symlink, directory or oversized entry), shared_item_changed (a side changed meanwhile, nothing discarded),
           # foreign_config_dir, corrupt_ledger and ledger_contended (another writer kept changing the ledger before anything was written).
           # A ledger write that fails after a file was replaced is logged, not refused: the reply reports the write, and the next apply records it. Local/SSH only, not on the remote allowlist (§5)
           # apply answers 400 invalid_shared_config, writing nothing, when the shared folder holds an overlay Puddle refuses (claude-code: a settings.json that is not a JSON object,
           # a symlink, or a key among hooks, statusLine, cleanupPeriodDays, __proto__, or a value a known Claude rule refuses). The message names the key, never its value
           GET  /api/profiles/:id/parity?agent=<id>             # (28.44, §5 Profile parity) per account of that agent: {account_id, label, logged_in, login_check, retention_days, usage, config, connectors}
           # live scrubbed login check after the retention floor (a check that times out, exits non-zero or prints no readable answer is login_check failed, never logged out);
           # usage windows, live report and remaining capacity; every shared config category, names, states and digests only
           POST /api/profiles/:id/parity/connectors?agent=<id>  # (28.44) on request only: connector names per logged-in account and what each lacks → {agent_type, connectors_url, accounts: [{account_id, connectors}]}
           # 400 without agent, 404 for an unknown profile or agent. Local and SSH only.
           GET  /api/profiles/:id/state      PUT (the profile's ui_state JSON — one workspace shared across its projects; debounced writes; 404 no_state until first write, no cross-profile seeding — §11)
           POST /api/profiles/:id/untitled   # new worktree-agnostic draft in profiles/<id>/untitled/ → {name: untitled-<n>.md} (10.3, §8)
           GET  /api/profiles/:id/untitled/:name   PUT {content}   DELETE      # draft content round-trip; the name pattern is the traversal guard
           POST /api/profiles/:id/history/imports         # 28.77, local/SSH: a Claude app export upload → 202 HistoryImport {id, profile_id, account_id,
                                             # state, phase, done, total, bytes, error}. Multipart: one `account_id` field, an account of this
                                             # profile (else 400 invalid_account / account_required), then 1 to 8 file parts, streamed into the
                                             # import's staging as part-<n>.zip (mode 0600, the browser's name never read). Storage admission
                                             # before the first byte, using a declared length. A ninth part, a part past 2 GiB or a body past
                                             # 8 GiB is 413 history_import_too_large {limit} as the bytes pass. A part not starting with a ZIP
                                             # signature is 400 history_import_not_zip. 409 history_import_running, 503 host_maintenance during a
                                             # pause or deletion, 507 storage_full. A body without Content-Length is 411 length_required before
                                             # anything is staged. The free space is probed as the bytes pass, at most every 64 MiB and closer
                                             # as the floor nears, and the upload stops with 507 storage_full before the volume would fall
                                             # under 256 MiB. No byte from the client for 10 minutes ends it with 408 history_upload_idle. Time
                                             # the daemon spends on bytes it has (a free-space probe, the parser, a staging write) does not
                                             # count. A staging file error is 500 history_import_failed and a form the parser cannot read 400
                                             # invalid_upload, both with a fixed message and nothing logged. Any other error is a defect: 500
                                             # history_import_failed, logged by its kind alone (such as TypeError). The import runs outside the request and never holds host
                                             # admission. A failed, cancelled, disconnected, idle or paused upload or import leaves no staging,
                                             # and a request that ends before it is staged frees the profile at once.
                                             # Neither the daemon, the frontend gateway nor Vite in development limits how long a whole request
                                             # takes (Node's requestTimeout is 0 on all three): a multi-hour SSH upload is not cut. This is kept
                                             # on purpose (X2). All three listen on loopback only. headersTimeout still bounds the headers and
                                             # keepAliveTimeout an idle connection, and the upload, the one route with a long body, has its
                                             # own 10 minute idle bound. A credential does not bound a body: Node keeps reading and dropping
                                             # the body of a request it has already refused, so the daemon gives a 401 or 403 whose body is
                                             # still arriving 30 seconds for it to end, then closes the connection. What stays open: on the
                                             # daemon, a local process with a credential can keep one request's body slow for as long as it
                                             # likes. On the frontend gateway and Vite, which run on the client machine, any local process can,
                                             # with or without a credential.
           GET  /api/profiles/:id/history/imports         # 28.77, local/SSH: {running, last}, this daemon's running import and the last that ended
           GET  /api/profiles/:id/history/imports/:import # 28.77, local/SSH: {import, report}. The report is read from reports/<id>.json, at most 4 MiB,
                                             # strict and bounded (1000 skipped and 1000 unread rows), counts and fixed codes only, null while
                                             # running. Its `members` says what the reader met: conversations read in all, members cut part-way
                                             # with the items read, members of the wrong shape (1000 rows shared, the rest counted) and members
                                             # that could not be opened, named only as conversations.json, projects.json, projects/*.json or
                                             # memories.json. An entry whose bytes fail its CRC-32 counts as cut at its end. An import that read
                                             # no conversation and found no whole conversations.json fails with history_import_unreadable. A
                                             # whole, empty one completes. 400 invalid_import, 404 not_found
           DELETE /api/profiles/:id/history/imports/:import # 28.77, local/SSH: cancel at the next message or write, or the upload at once → 204, idempotent
           GET  /api/profiles/:id/history/archive?cursor=&q=&limit= # 28.78, local/SSH: {chats, total, matched, next, rebuilt}. Read in the history
                                             # worker: at most 200 chats, newest first by updated, created, uuid. q (1 to 200 chars) is a
                                             # case-insensitive plain substring of the title, matched here. Each chat lists at most 50 continued
                                             # projects, `continued_cut` saying when there were more. The worker keeps the parsed manifest
                                             # until the manifest or the conversations folder changes, or another task starts, or it ends. A missing
                                             # manifest is rebuilt and a corrupt one kept beside. A readable one is reconciled with the chat files:
                                             # a file it lacks is adopted, an entry whose file is gone dropped, and the chats `manifest.pending` names
                                             # read again (`rebuilt.reason` `reconciled`). `rebuilt` names what was lost, once: a rebuild or
                                             # reconcile the history index's pass did first is kept in `manifest.rebuilt` and said by the next
                                             # list. A reconcile whose manifest
                                             # write stays busy still answers, and the next list writes it. 409 history_archive_newer, 400
                                             # invalid_range for a foreign cursor, 503 history_busy after two seconds behind an import, or when
                                             # a rebuilt manifest cannot be written.
           GET  /api/profiles/:id/history/archive/:uuid?from=&before=&part=&limit= # 28.78, local/SSH: {chat (header), total, first, last,
                                             # messages}. At most 100 messages and 256 KiB, forward from `from` or backward ending at `before - 1`
                                             # (exclusive). Each message is typed parts (prose, thinking, tool-call, tool-result, attachment,
                                             # unknown) with offset, length and shown, and its `first_part` index. Fences over 64 KiB are cut. At
                                             # most 1000 parts, and a message sent alone stops at the part that spends the page: `rest`
                                             # {offset, length, part} names the next part, read with `from=<n>&part=<part>`. Found at the .offsets
                                             # records, each checked against its marker. Stale offsets are rebuilt in the worker. 400
                                             # invalid_chat or invalid_query, 404 not_found, 409 history_path_unsafe for a file of the wrong
                                             # type, 503 history_archive_changed when the file changed while read, history_busy, and on every
                                             # archive route host_maintenance while the profile is being deleted. The manifest is not read
                                             # here, so a newer archive format is refused by the list only (409 history_archive_newer).
           GET  /api/profiles/:id/history/archive/:uuid/block?offset=&length= # 28.78, local/SSH: at most 256 KiB inside one part,
                                             # application/octet-stream, as a download with nosniff, `x-puddle-part` naming the part's type.
                                             # A fence's bytes come raw. Prose comes with the escape removed from each line starting inside the
                                             # range, so it can be shorter than length: the next range still starts at offset + length. 400
                                             # invalid_range otherwise.
           GET  /api/profiles/:id/history/archive/:uuid/artifacts/:n # 28.78, local/SSH: recovered artifact n as text/plain, at most 16 MiB
                                             # (413 artifact_too_large), attachment, nosniff, a sandboxing CSP, no-store.
                                             # 400 invalid_artifact for a number that is not positive decimal, 404 when it has no file.
                                             # 409 artifacts_held when the folder belongs to another version of the chat.
           GET  /api/profiles/:id/history/search?q=&scope=&project=&limit=&client= # 28.79, local/SSH: past-chat search,
                                             # {conversations, coverage, cut, partial, project_cut}. q is 2 to 200 characters after every
                                             # control character becomes a space and the ends are trimmed. scope all|chats|archive (default
                                             # all), project a project id of this profile, limit 1 to 20 (default 20), client a key of at
                                             # most 32 [A-Za-z0-9_-]. A repeated or unknown key is 400 invalid_query. At most 20
                                             # conversations, best first, each with its title (title_cut), updated time, kind chat|archive and
                                             # 1 to 3 hits {role, at, snippet (at most 300 characters), marks [[start, length]] in UTF-16
                                             # units, target}. A target is {kind:'session', project, session, cursor} for a chat a placement
                                             # holds (the newest not archived, else the newest archived, one in `project` first),
                                             # {kind:'conversation', agent, ref, cursor} for one none holds, or {kind:'archive', uuid,
                                             # message} (null for an artifact no message names). The cursor is an entry cursor of the
                                             # transcript route. Runs in the history worker, only inside an index window: the index's own
                                             # tokenizer builds the expression, each word a quoted phrase, the last token whole (1
                                             # character), a prefix (2 or 3) or the whole word and then the words it starts (4 or more).
                                             # The probe streams the newest rows first, keeps at most 20,000 in 500 ms, and ranks with
                                             # bm25 only when it saw every match and they were at most 20,000. Otherwise by time. Two or
                                             # more terms that are each in more than 10,000 rows are probed one term at a time in rowid
                                             # windows, newest first, and then never ranked. Every hit is read back from its transcript or
                                             # archive chat and checked again before it is returned, and a conversation whose rows only
                                             # start a partly typed last word is left after three of them (forty in one search).
                                             # cut: not every match was looked at. partial: a match could not be checked this time, or the
                                             # read-back bounds (120 reads, 60 sources, 16 MiB) ran out, keeping the hits already checked. project_cut: the project holds more
                                             # than 2,000 conversations. coverage {known, caught_up, parked, building, stopped}. Two
                                             # searches of a profile run, eight wait, the next is 503 history_busy, as is one the worker has
                                             # not started two seconds after admission, or one with no index window. 400
                                             # history_query_empty when no word has a token, 404 for an unknown profile or a project of
                                             # another, 409 history_superseded for an older search of the same client, 503 history_slow past
                                             # its two seconds in the worker, 503 history_unavailable when the index cannot be opened, and
                                             # host_maintenance while the profile is being deleted. The query is never logged.
           GET  /api/profiles/:id/history/resolve?link=<link> # 28.80, local/SSH: where a past-chat link opens,
                                             # {result:'target', target} with a search hit's target, or {result:'moved'}. One `link` key, a
                                             # puddle://chat or puddle://archive link of at most 512 characters, anything else 400 invalid_query.
                                             # A link naming another profile is 404 as an unknown profile is. A chat link opens the
                                             # conversation's placement (chosen as search chooses it) or the conversation itself, with the
                                             # cursor of the record's line, found by the worker in the index. A record not indexed yet has its
                                             # one source caught up by the index builder, for at most 10 s, then is looked up once more.
                                             # `moved` only when Puddle knows: no conversation, a missing one, one the index's source rules
                                             # refuse, or no indexed message with that record uuid after its source was caught up. A record
                                             # holding only thinking or a tool call has no row, so a hand-typed link to it is moved too. An
                                             # archive link reads one message: a chat not in the archive or a number past its count is moved.
                                             # One resolve of a profile runs, four wait, the next is 503 history_busy, as is one waiting two
                                             # seconds for its slot or its lookup, one with no index window, or a source not caught up in
                                             # time. 503 history_unavailable when the transcript cannot be read now (a passing fault, a
                                             # missing file, a deferred catch-up). Never moved for a passing fault. The link is never logged.
           GET  /api/profiles/:id/history/conversations/:agent/:ref/transcript?before=&after=&limit= # 28.80,
                                             # local/SSH: a page of a conversation in the session transcript route's page shape, with no
                                             # events. The query is that route's, without the subagent `agent` field (400
                                             # transcript_invalid_request with it). A bad :agent or a :ref over 128 characters is 400
                                             # transcript_invalid_request before any lookup. It serves only a conversation that may be an index
                                             # source, of an agent with a transcript hook, and checks its file as the index does (no link, no
                                             # conflict copy, inside the profile's folder). Every refusal is the same 404 {code:'not_found',
                                             # message:'No such conversation'}. A passing fault is 503 history_busy (deferred locate) or
                                             # history_unavailable, never 404. File read errors keep the session route's transcript_* codes.
                                             # Needs no index window and no worker.
Config     GET  /api/config                  PATCH (daemon-scope settings; affects all profiles; the port lives in config.json / --port only and is never surfaced in the UI)
Host       GET  /api/host                    # daemon identity {username, hostname, home, displayName?, platform?, osBuild?} (28.60: `platform` is the daemon's process.platform, absent from older POSIX daemons, and `osBuild` is the Windows build number, Windows only, and a Windows `home` is canonical) — the UI's location indicator; displayName is config.json's user-chosen host label, shown in place of the hostname when set (ssh commands always use the real hostname); the origin/port never appears in the UI
Agents     GET  /api/agents                  # registered adapters: id, display name, capabilities the UI gates on,
                                             # plus `binary` and `available` (is that executable on the daemon's PATH)
                                             # 28.53: optional `launch_options` {models: [{value, label}], efforts} (§5 Model and effort)
                                             # 28.74: optional `account_import` {example?}, only for an agent whose accounts can import a config dir
                                             # 28.75: optional `single_account` {note}, for an agent with one sign-in per computer user
                                             # 28.76: optional `skip_downgrade_check: true`, for an agent whose resume or switch that turns skip-permissions off the host may refuse (§11)
Accounts   GET  /api/accounts?profile=…      POST /api/accounts {profile_id, agent_type, label, skip_permissions_default?, import_dir?}   # import_dir: copy a pre-existing config dir (§2)
                # 28.75: a second account of an agent with `single_account`, in any profile → 409 single_account (§5)
           PATCH /api/accounts/:id {label?, skip_permissions_default?}   # rename (label only; config dir stays put) + §11 gate opt-in
                # Windows daemons (28.60): a label Windows cannot store as a folder → 400 invalid_name, and one differing from another label
                # of the same agent and profile only in case → 409 account_exists.
                # Every host: a new account whose label names a renamed account's kept folder gets a fresh suffixed folder of
                # its own (`<label>-2`, and so on), so two accounts never share a config directory.
                # 28.61: a leftover folder no account row names (a deleted account's, still held when it was removed) is removed on
                # create, and one that still cannot be removed → 409 path_busy {details.cause}
           DELETE /api/accounts/:id                  # 409 while any of its sessions is non-archived; removes the config dir (logs the account out);
                # Windows retries a held dir asynchronously, then logs and leaves it (the next create of that label removes it)
           POST /api/accounts/:id/login      # spawns interactive login PTY; UI attaches like a session; response may carry an adapter `hint` (13.1) the dialogue shows
                                             # 28.73: the login watch starts, or checks at once when the PTY was already running
           POST /api/accounts/:id/login/close  # 28.73, local/SSH: the login dialog closed. Checks the sign-in now → {logged_in, login_state, running}.
                                             # A new sign-in ends the agent (login_state signed_in). Otherwise it keeps running, watched, for LOGIN_KEEP_OPEN_MS without a viewer
           POST /api/accounts/verify {profile_id}  # 28.73, local/SSH: 202 {checking}. Background re-check of the profile's accounts, at most once a minute each
           GET  /api/accounts/:id/usage      # session counts + last activity (puddle); best-effort agent token totals; live_usage (context fill %, cost) via the status line; subscription rate-limit windows via the agent's own CLI (logged-in accounts, daemon-cached) — all nullable
                                             # 28.56: answers at once from the last reading and never waits for the agent. agent_usage_at, subscription.captured_at and subscription_state (current | refreshing | unavailable) say how old it is. current only while the windows are fresh, so stale windows no read could replace are unavailable. A stale value starts one background read per account, and the WS `account` message follows when it ends. Local/SSH only
                                             # 28.72: agent_usage counts only the turns this account answered. Optional agent_usage_shared counts the turns it or another account of the profile answered, where Puddle cannot tell which ("Account usage attribution")
Repos      GET  /api/fs/dirs?prefix=…        # directory autocomplete for repo registration (dirs only, dotdirs included, is_git flag)
           GET  /api/repos                   POST /api/repos {path, default_base_branch?, onboarding_notes?, fetch_enabled?}   # omitted/empty base follows the clone's current branch on every new session (detached → main)
           PATCH /api/repos/:id               # same fields (onboarding_notes also updatable via the .puddle marker-file sync — §4)
           POST  /api/repos/:id/fetch         # manual fetch now; path must be an existing git repo (validated on POST; ~ expands on the host; re-registering a known path returns it)
                # Windows daemons (28.59): POST /api/repos answers 400 unsafe_repository, with git's own message, when git's
                # safe.directory ownership check refuses the repository; a repository is registered under its canonical native
                # spelling, so another case or separator re-registers the same one. Only this manual fetch may prompt through
                # Git Credential Manager; project-open, periodic and create-time fetches run with prompts switched off.
           GET   /api/repos/:id/branches      # local + fetched remote heads, deduped, default base first; entries are {name, is_session, session_title} so pickers can label puddle-owned branches
           GET   /api/repos/:id/worktrees     # {worktrees:[{path,branch,is_primary,dirty,local_only}], orphan_branches:[{name,local_only}]}; feeds the worktree manager (§8)
           GET   /api/repos/:id/worktrees?view=list  # 28.63, local/SSH only: {worktrees:[{path,branch,is_primary}]} from one `git worktree list`; feeds the join picker (§4), kept 10 s
           DELETE /api/repos/:id/worktrees?path=            # prune a worktree dir (branch kept); refuses clone/dirty/live-session (§8)
                # Windows daemons (28.59): 409 worktree_busy with details.cause 'open_handle' while another programme holds the tree open
           DELETE /api/repos/:id/branches?name=&confirm=    # delete an orphaned branch (no worktree); refuses branch_in_use; confirm required when local-only (§8)
Projects   GET  /api/projects?profile=…      POST /api/projects {profile_id, repo_id, name}   # ids are 10-hex handles (/project/:id); 28.55: rows carry kind `code` or `chat`
           POST /api/projects/chat {profile_id, name, parent?, abbrev?, colour?}   # 28.55, local/SSH only: creates and registers a chat folder (§11 Chat projects)
                # 201 with the project; 400 invalid_parent, parent_missing, chat_folder_forbidden; 409 project_exists, chat_folder_exists; all before any write
           PATCH /api/projects/:id {name?, archived?}   # rename (UNIQUE(profile,name) → 409) and/or archive (reversible hide, §11)
           GET  /api/projects/:id            # detail incl. sessions with status
           POST /api/projects/:id/archive
           POST /api/projects/:id/conversations/refresh # 204 immediately; coalesced activation-driven native scan
Sessions   GET  /api/sessions?project=…&status=…
           POST /api/sessions {project_id, account_id?, kind?, base_branch?, branch?, separate_branch?, cwd?, title?, prompt?, skip_permissions?, model?, effort?}
                # 28.53: model/effort are stored as agent_model/agent_effort (§5 Model and effort); 400
                # launch_options_unsupported for a terminal or an agent without a catalogue, 409 when the
                # selected runtime release lacks launchOptions: 1, before anything is created; refused remotely
                # kind defaults 'agent' (needs account_id); kind:'terminal' spawns a plain shell with
                # no account/agent and defaults separate_branch to false (§4 Terminal sessions)
                # agents whose CLIs mint conversation ids return immediately with agent_session_ref:null;
                # the daemon captures and persists the native ref asynchronously (§5)
                # cwd: TERMINAL only (400 cwd_terminal_only otherwise) — a worktree-relative directory
                # the shell starts in, confined to the worktree and persisted, so a resume
                # returns to it (400 cwd_not_a_directory if it is not one) (§4, §8)
                # separate_branch defaults true for agents; false = work directly on the base branch in a
                # shared worktree (§4 Relaxed isolation) — branch must then be absent (400 branch_with_shared)
                # branch naming: requested branch → prefix + title slug → prefix + first words of the
                # prompt → prefix + a memorable adjective-noun-element triple (quiet-tarn-fire) — never a uuid fragment
                # skip_permissions is honoured only if the profile gate AND the account opt-in allow it;
                # otherwise the request is rejected (400) — enforced server-side, no CLI/API bypass
                # Windows daemons only (28.58): an interactive agent's first prompt, after the launch text
                # it may get (onboarding preamble or concurrency note), must fit 24,000 characters as quoted
                # on a command line (Windows caps one at 32,767), else 400 prompt_too_long before any
                # worktree, session row or launch intent exists (headless prompts go on stdin and are not measured)
           GET  /api/sessions/:id            # detail incl. git summary and optional conversation_id,
                # parent_conversation_id, conversation_missing, branch_owner, native_sync,
                # limit_reached_at (also on list rows, §5 Limit detection),
                # pending_prompt (28.50, also on list rows, local/SSH only, §5 Pending prompt on sessions);
                # agent_session_ref/agent_title remain public join fields, not placement columns
           PATCH /api/sessions/:id {title?}   # rename (does not rename the git branch)
           POST /api/sessions/:id/resume | /kill                # lifecycle
           POST /api/sessions/:id/prompt/answer {prompt_id, choice: approve|deny}   # 28.51 → {sent: true}
                # once the owner typed the dialog's digit after its screen check (§5 Answer with a screen check).
                # 409 prompt_changed | prompt_not_on_screen | prompt_unchecked | prompt_unsupported typed nothing.
                # 502 prompt_uncertain: not sent again. Never retried. Local/SSH only
           GET  /api/sessions/:id/agent-settings   # 28.54 → {model, effort, choose, launch_options?}
           PUT  /api/sessions/:id/agent-settings {model: string|null, effort: string|null}   # 28.54, same reply
                # stores the whole choice and never touches the agent (§5 Model and effort). choose:
                # available | agent_unsupported | runtime_outdated. 400 launch_options_unsupported for a
                # terminal, huddle or an agent without a catalogue, 409 when the selected runtime release
                # lacks launchOptions: 1 (clearing both stays allowed). Local/SSH only
                # create, resume, runtime restart and migrate answer 409 retention_unconfirmed when the pre-launch step (§5)
                # cannot confirm the transcript retention floor in the launching account; nothing changes
           POST /api/sessions/:id/archive | /unarchive          # reversible hide, no body (§4): archive kills a live
                # session first, keeps the worktree/branch/conversation, and is idempotent on an archived one;
                # unarchive → exited (resume disabled if worktree gone)
           GET  /api/sessions/:id/migrate/preflight      # what a migration would interrupt (§5, 28.42):
                # {busy, processes: [{pid, term, command, kind: mcp|process, elapsed_seconds}] | null, omitted,
                # reason: unsupported_platform | runtime_unavailable | inspection_failed | null, fingerprint}.
                # Commands have credential-like values redacted, MCP entries name only the executable.
                # ?account_id=<target> (28.70) adds folder_trust: trusted | carried | asks when the agent
                # has a folder trust question (§5, "Folder trust"), not part of the fingerprint.
                # With a target, &permissions=1 (28.76) adds skip_downgrade_refused: whether migrate would
                # answer 409 skip_downgrade_unsupported (§11), not part of the fingerprint either.
                # 400 not_migratable for a non-agent session, 400 invalid_query. Local/SSH only
           GET  /api/sessions/:id/continue-capacity     # (28.71, §5 "The model of a limit", K19) for the chat's
                # limit banner: {model: "Haiku" | null, accounts: [{account_id, remaining_percentage | null}]},
                # every other account of the session's profile and agent, counted over the windows that apply
                # to its stored model from what the host holds (no login check, no wait for /usage).
                # ?limit_model=<the limit the chat shows> (optional, plain name). 400 invalid_query,
                # 404 for an unknown session. Local/SSH only
           POST /api/sessions/:id/migrate {account_id, expected_preflight?}    # tier-1: same agent, resume on another account (§5) — IMPLEMENTED
                # expected_preflight (28.42): recomputed inside the stop review, 409 migration_review_changed,
                # nothing stopped, when it differs
                # 28.66: sends the profile's continue message over an unanswered last turn, or at a
                # hook or status-row limit the transcript cannot settle, never while a turn runs
                # (§5 Continue prompt), refused before the stop like automatic continue's
                # validations in order: target exists (404) → same profile (400 cross_profile_account) →
                # same agent_type (400 agent_mismatch) → not the current account (400 same_account) →
                # not archived (409 session_archived) → target logged in (409 account_logged_out) →
                # conversation reachable (409 migration_unsupported when neither the shared store nor a
                # migrateSession hook can carry it, or on Windows when an account cannot hold a junction).
                # A live session is killed first; skip_permissions is re-evaluated for the target (§11.4).
                # A failure after the stop and before the target's launch resumes the session on the source
                # account and answers 409 saying so (§5). Returns the resumed session detail.
           POST /api/sessions/:id/handoff {account_id}    # tier-2 cross-agent hand-off; returns the NEW session
                # handoff order: same profile (400 cross_profile_account) → a DIFFERENT agent (400 same_agent —
                # same-agent targets belong on /migrate) → not a terminal session (400 not_migratable) →
                # not archived (409 session_archived) → worktree present (409 worktree_missing) → target agent
                # installed (424 agent_not_installed) and logged in (409 account_logged_out). The new session
                # joins the source's worktree and branch; the SOURCE IS LEFT RUNNING and untouched, and the two
                # are linked by `handed_off_to` / `handed_off_from` events. A Windows daemon composes the
                # briefing to fit its first-prompt budget (§5), so 400 prompt_too_long only follows a
                # concurrency note too long to leave room for it.
           GET  /api/sessions/:id/transcript?agent=&before=|after=&limit=   # one chat transcript page (§5, 28.45):
                # transcriptPageSchema, newest page without a cursor, limit 1 to 200 (default 50), reply at most
                # 256 KiB. agent (28.49, 1 to 64 lowercase hex) pages that subagent's own conversation, with no
                # events or conflict copies. Any other or repeated query key is 400 transcript_invalid_request. 404 transcript_unsupported
                # | transcript_unavailable, 409 transcript_cursor_stale (reload the newest page), 400
                # transcript_cursor_invalid, 503 transcript_busy. Local/SSH only
           GET  /api/sessions/:id/env        # captured env (§4): names + byte sizes + optional values (16.2)
           DELETE /api/sessions/:id/env      # drop every captured var (new spawns stop receiving them); returns {cleared}
Scratchpad GET  /api/scratchpad?profile=…&project=…   # profile-scoped + the project's own, ordered
           POST /api/scratchpad {profile_id, scope, project_id?, body, title?, tags?, agent_type?}
           PATCH/DELETE /api/scratchpad/:id   # PATCH position = drag-reorder (fractional midpoint)
Layouts    GET  /api/layouts?profile=…&project=…   # saved layouts (12.2): profile-scoped + the project's
           #                                         own, by name; without `project`, ALL of the profile's
           POST /api/layouts {profile_id, scope, project_id?, name, layout_tree, active_session?}
           PATCH/DELETE /api/layouts/:id      # PATCH name = rename; layout_tree (+active_session) = save over
Compile   GET  /api/compilation/capabilities # daemon-host provider availability, source/input extensions, executor, eager support (17.1)
           POST /api/compilation/run           # {source:{session,path,root?},provider?} → provider/executor/revision/resolved source/artefacts/terminal?
           PUT  /api/compilation/mode          # the same target + on_demand|eager; eager registers observation and performs an initial build
           POST /api/compilation/status        # pollable per-target mode/run/result/error state for eager builds
           POST/PUT /api/compilation/settings  # per-file command lookup/override; inherits profile language defaults (17.3, 24.4)
           POST/PUT /api/compilation/defaults  # {profile_id,provider} lookup; PUT adds mode,command (null resets) (24.4)
Notebooks GET  /api/notebooks/kernels         # installed host kernels, cached bounded discovery (24.6)
           POST /api/notebooks/status          # {source} → stopped/starting/idle/busy/dead + selected kernel
           POST /api/notebooks/kernel          # {source,action:select|interrupt|restart|shutdown|select-python|install-python,kernel?,python?}
           POST /api/notebooks/environments    # {source} → bounded Python discovery, including missing packages (25.1)
LaTeX     POST /api/latex/synctex              # managed PDF target + page/x/y → confined rooted source + line/column (17.1, §8)
Files      GET  /api/worktrees/:sid/tree?path=…      # + optional absolute `root=` (10.2): browse override for parent-directory
           GET  /api/worktrees/:sid/file?path=…      #   navigation (§8) — on GET tree/file/media/download, the file PUT (10.4,
           #                                             so external tabs save to the file they read), since 12.3 the fs
           #                                             mutations + upload (making the browse tree the worktree tree), and
           #                                             since 12.4 the git family below. Every path stays
           #                                             `containedPath`-confined under the OVERRIDDEN root, and each
           #                                             mutation's returned `path` is relative to it. Body paths stay relative:
           #                                             an absolute one is still a 400 `path_outside_worktree`.
           # `:sid` = the NIL uuid (12.4): a DIRECTORY target — no session, work against `root=` (400 `root_required`
           #                                             without it). What binds the left sidebar to a project's own repository
           #                                             directory when no session qualifies (§8); a `base` diff then compares
           #                                             against the default branch of the repo registered at that path, else
           #                                             `HEAD`. The nil uuid is already a valid `sessionId` (10.3), so nothing
           #                                             persisted had to change.
           #                                         # file GET: 5 MiB read cap (413 `file_too_large`)
                PUT (write; body = full content; optimistic `expected_mtime_ms` — mismatch or a file that
                # no longer exists → 409 `stale_file`; omit it to overwrite unconditionally)
           GET  /api/worktrees/:sid/resolve?path=…&line=…&root=… # validates terminal/palette path targets; root supports a directory target
           POST /api/worktrees/:sid/paste {mime, data, destination?}  # base64 clipboard image → .puddle/pastes/; returns {path} relative to the worktree (§7)
                # 28.52: destination `uploads` writes uploads/image-<stamp>-<rand>.<ext> instead (chat attachments, see below), adds `uploads_tracked`; `pastes` is the default
           POST /api/worktrees/:sid/upload?dir=…            # multipart file upload into a worktree directory, path-contained (drag-in transfer — §8);
                # a multipart filename may carry a dir-relative path (folder drops) — intermediate directories are created, `..`/`.` segments dropped, never resolved;
                # 512 MiB actual-byte per-request cap (413 `upload_too_large`), enforced while streaming into private disk staging; up to 10,000 files / 8 MiB of relative filenames per request — the web batches big drops into ~64 MiB requests; a same-name file already there is overwritten silently
           POST /api/worktrees/:sid/upload?destination=uploads  # 28.52, local/SSH only: chat attachments (chat mode C26) → {files, uploads_tracked?}
                # needs a session and takes no `dir` or `root` (400 `invalid_destination`, as is any other destination value); files land flat in the worktree's own uploads/,
                # created on first use; a link or file named `uploads` is 409 `uploads_not_a_directory`, checked before the body is read, again after the git exclusion
                # (which may wait for the Git lock) and around every exclusive create; a request that fails partway removes the files it already wrote;
                # each name keeps only its last path part (either separator), letters, digits, `.`, `_`, `-` and space (anything else becomes `_`), drops leading and
                # trailing dots and spaces, suffixes Windows device names (`CON_.txt`) and is cut to 120 bytes keeping the extension; a taken name becomes `report-2.pdf`
                # (exclusive create, never overwrites or follows a link; 409 `upload_name_taken` after 1,000 tries); 64 MiB per file, 128 MiB and 20 files per request (413)
                # before the first file is written, `/uploads/` joins `<git common dir>/info/exclude` once, anchored to the root, unless this worktree's index tracks a
                # file under uploads/: the tracked check runs in the calling worktree on every attachment, and `uploads_tracked: true` reports it; the exclude file is
                # shared by all worktrees, so a line another worktree wrote stays and still hides new untracked files beside the tracked ones; a failure leaves it absent
                # 28.55: in a chat project nothing is excluded, so attachments stay visible and searchable, and the reply carries no `uploads_tracked`
           GET  /api/worktrees/:sid/download?path=…         # file → bytes; directory → zip stream excluding `.git` and symlinks (Content-Disposition attachment) (§8)
                # asynchronous traversal, one active file plus one successor; ZIP metadata capped at 10,000 files / 8 MiB of paths / depth 128; exceeding a bound fails the stream rather than returning a truncated archive
                # uploads and directory downloads share four active transfer slots (503 `transfer_busy`); cancellation closes source streams and enumeration handles
                # uploads validate the complete multipart body and resolve every destination path inside the root before the first destination write (one escaping part refuses the whole request with 400 `path_outside_worktree`), preserve symlink/hard-link/mode overwrite semantics, and remove private staging on success/failure/cancellation; cancellation during commit finishes the current file and stops between files (a batch is not a filesystem transaction)
           GET  /api/worktrees/:sid/media?path=…            # file → raw bytes with its real content-type (image/*, video/*, audio/*, application/pdf) + inline disposition, for the media viewer; octet-stream fallback for unknown types (§8)
           GET  /api/worktrees/:sid/preview-asset?path=…    # 21.1: optional validated root; up to 8 MiB as {mime,data} (base64), bounded JSON for encrypted remote previews; 413 preview_too_large above the cap
           POST /api/worktrees/:sid/create {path, kind:file|dir}   # empty file / mkdir -p; 409 `already_exists`; path-contained (§8)
           POST /api/worktrees/:sid/rename {from, to}       # one fs.rename — rename or move; 404 missing, 409 `already_exists` (§8)
           POST /api/worktrees/:sid/copy   {from, to}       # recursive copy; `to` auto-suffixed ` copy` on collision; returns the final {path} (§8)
           POST /api/worktrees/:sid/transfer?root=…          # 16.3: {operation:copy|move, source:{session_id,root?}, from, to};
                # server-local cross-filetree transfer into the URL/root-addressed destination; copy suffixes collisions,
                # move rejects them and falls back to copy-then-delete only when rename crosses filesystems (§8)
           POST /api/worktrees/:sid/delete {path}           # recursive remove — no host trash (§8)
                # Windows daemons (28.60): absolute paths answered canonical and native (C:\x, stored case), relative ones with /.
                # Either separator and ~\ are accepted, and a bare C: root browses the drive root. resolve 404s UNC/device paths
                # outside the target without opening them. A drive root lists held-open system files (pagefile.sys) with size null,
                # and a directory zip leaves them out. create/PUT/rename/copy/transfer destinations and uploads refuse names Windows
                # cannot store with 400 invalid_name before writing. rename/delete/move held open or denied → 409 path_busy
                # {details.cause: EBUSY|EPERM|EACCES}. A cross-volume move first proves its source can go, and answers 409
                # source_not_removed {details.cause} when the copy succeeded but the source could not be removed. 28.61: should the
                # probe rename back fail (for about ten seconds, or because a new entry took the original name, never replaced), it
                # answers 409 source_stranded {details.cause, details.probe} naming the absolute probe path, having copied nothing.
                # Delete and move retries wait asynchronously. A case-only rename of one entry is allowed. POSIX daemons are unchanged
Git        # every route below takes the same optional absolute `root=` since 12.4 (ignored before it), so the
           # Changes, History, and Search navigators can report a DIRECTORY target's git state (the nil `:sid` above)
Git        GET  /api/worktrees/:sid/git-status                # whole-worktree porcelain map [{path, status}] for tree decorations; status ∈ untracked|modified|added|deleted|renamed|conflicted|ignored (§8)
           GET  /api/worktrees/:sid/git-repositories          # 15.3: owning + ignored nested repositories + recursive submodules;
                # porcelain-v2 branch/upstream/ahead/behind metadata and staged/unstaged/conflict groups; explorer entries rebased to visible root
           GET  /api/worktrees/:sid/diff?against=base|head|<sha>&area=staged|unstaged   # name-status list; `against=base` resolves to the
                # merge-base of the base branch (`origin/<base>` when it exists, else local) and HEAD;
                # `against=head` without area is working tree vs. HEAD; staged is HEAD→index, unstaged is index→working tree
           GET  /api/worktrees/:sid/file-at?ref=…&path=…      # blob content for DiffEditor 'original'
           GET  /api/worktrees/:sid/index-file?path=…         # deepest owning repository's index blob (staged/unstaged diff side)
           GET  /api/worktrees/:sid/git-original?path=…       # deepest owning repository's HEAD baseline for ordinary-editor gutter indicators;
                # explicitly reports outside/ignored/untracked/unborn/binary cases and follows staged renames back to the HEAD path
           POST /api/worktrees/:sid/git-stage|git-unstage     # {repository, paths}; literal repository-relative confined pathspecs
           POST /api/worktrees/:sid/git-commit                # {repository, message, stage_all?}; staged content only unless stage_all was confirmed
           POST /api/worktrees/:sid/git-fetch|git-pull        # {repository}; pull is fast-forward-only
           POST /api/worktrees/:sid/git-push                  # {repository, set_upstream?}; set_upstream publishes the current named branch
                # git failures answer 409 git_failed with git's stderr; Windows daemons (28.59) answer 400 unsafe_repository instead
                # for git's safe.directory refusal. On Windows, pathspec lists and commit messages reach git on stdin, clear of the
                # 32,767-character command line, and every git call runs git.exe from PATH with core.longpaths enabled
           GET  /api/worktrees/:sid/log?limit=…&skip=…        # history; each commit carries its `parents` (graph lanes)
           GET  /api/worktrees/:sid/show/:sha                 # commit detail + changed files
           GET  /api/worktrees/:sid/search?q=…&regex=&case=&word=   # filename + content search (git grep; regex=PCRE)
Ports      GET  /api/sessions/:id/ports       # detected listeners for the session pid tree (platform-specific — §9)
Proxy      ALL  /proxy/:sid/:port/*           # tier-2 HTTP reverse proxy, WS upgrade passthrough
```

WebSocket at `/ws`, message envelope `{t: string, ...}`:

```
client → server:
  {t:'attach',  session, term, cols, rows}     # term: 'agent' or a shell id ('shell-1', …)
  {t:'attach',  session, term, observe: true}  # 28.46: observe with no size; the PTY is never resized for it
  {t:'stdin',   session, term, data}
  {t:'resize',  session, term, cols, rows}
  {t:'detach',  session, term}
  {t:'spawn-shell', session}                   # bash PTY cd'd into the worktree; reply carries the new shell id.
                                               # On the project-less `home` stream: a shell at ~ on the daemon host
                                               # (§11); while one is live the reply is ITS id — never a second shell
  {t:'kill-shell', session, term}              # terminate a shell PTY (never the agent term); viewers learn via `exit`
  {t:'subscribe-status'}                       # sidebar live updates
  {t:'subscribe-transcript', session}          # 28.47: follow a session's transcript (local/SSH, at most 16)
  {t:'unsubscribe-transcript', session}        # 28.47: stop following it

server → client:
  {t:'shell-spawned', session, term}           # id for a spawn-shell request
  {t:'replay',  session, term, data}           # self-contained ANSI screen + scrollback snapshot on attach
                                               # (28.46: an observe attach's replay adds cols, rows when known)
  {t:'output',  session, term, data}
  {t:'status',  session, status, last_activity_at}
  {t:'renamed', session, title}                # title changed (UI rename or agent self-naming)
  {t:'agent-prompt', session, pending_prompt?} # 28.50: the session's pending_prompt changed (absent: unknown,
                                               # null: none open), local/SSH only until chat-mode C33
  {t:'session-switched', source_session, target_session, target_project, cause, outcome}
                                               # exact native clear/resume/fork rebound, or focus an existing runtime
  {t:'sessions-changed', project_ids}          # catalogue-created/recovered/missing/renamed placements; invalidate lists
  {t:'transcript-changed', session}            # 28.47: a followed transcript grew, pull after=<newer>
  {t:'transcript-reset', session, reason}      # 28.47: truncated, replaced or missing, reload the newest page
  {t:'transcript-subscribed', session}         # 28.47: the one reply to a subscription that is followed now
  {t:'transcript-unavailable', session, reason} # 28.47: the one reply to a refused subscription, busy or refused
  {t:'history-import', profile_id, import}    # 28.77: an import's state, at most four a second per import, the final state always sent
  {t:'history-changed', profile_id}            # 28.77: an import that ended changed the profile's archive, once at its end
  {t:'history-index', profile_id, coverage}    # 28.79: the search index's coverage {known, caught_up, parked, building,
                                               # stopped}, at most once a second while it builds, always when a window ends
                                               # (all three to every local/SSH status subscriber, dropped for remote leases and by the connector)
  {t:'exit',    session, term, code}
  {t:'error',   message}
```

**Live transcript hints** (28.47, chat mode C11): `subscribe-transcript` follows one session's transcript through the daemon's shared followers (§5, "Chat transcript projection"). Hints only, never entries: the browser pulls pages from `GET /api/sessions/:id/transcript`. Hints are held for 100 ms and sent as one per session per connection, a reset winning over changes, so a burst of writes costs one pull. A connection holds at most 16 subscriptions, a repeated one is kept as it is, and closing the socket releases them all. Each subscription gets exactly one reply, in order: `transcript-subscribed` when the session is followed (a repeat included), or `transcript-unavailable` with `reason` `busy` for a seventeenth subscription or a host already following 64 sessions, and `refused` for an unknown session, a host without followers and a remote profile lease (also refused by the connector until roadmap chat-mode C33). A refusal names its session and never uses the generic `error` message. Following holds no writers, so maintenance does not refuse subscribing or unsubscribing. Every message here carries `session`, so profile scope would hold it to the owning profile.

**Synchronised terminal redraws**: the browser's pinned xterm 6.0.0 receives a narrow compatibility fix for standalone `CSI ? 2026 l`: ending synchronised output requests the cursor row instead of the whole viewport. Its existing renderer merges pending dirty ranges across writes, retains cursor and full-screen invalidations, and keeps the native missing-end timeout. Compound mode resets retain xterm's normal handling. PTY bytes, parsing and screen state remain unchanged.

**Multi-viewer semantics**: any number of viewers (browser windows/tabs, `puddle attach`) may attach to the same session concurrently; `output`, `status`, `renamed`, and `exit` are broadcast to all attached viewers, and `stdin` is accepted from any of them (last-writer-wins, like tmux). **Attach restores canonical terminal state** (2026-08-14): the daemon parses every filtered PTY byte through a headless xterm and atomically persists its screen, cursor, terminal modes, and 20,000-line scrollback beside the diagnostic raw log. An arbitrary raw-log tail is not a screen snapshot — it can begin halfway through a cursor-addressed TUI redraw, so resetting a cached browser terminal and writing that tail produced the blank screen and displaced fragments seen after leaving and returning. The `replay` message now carries the headless terminal's self-contained ANSI serialisation, reflowed to the attaching viewer; legacy terminals without a snapshot import their log tail once. Output arriving while a snapshot is made is held for that viewer and delivered after replay, establishing an exact boundary with neither gaps nor duplicates. The persisted state is released from daemon memory when its PTY exits and loaded on demand after a daemon restart. This lives in the agent-agnostic PTY layer and therefore covers every coding agent, login terminal, and shell. A login terminal's screen stays in memory only (K21 review, `persistScreen: false` beside its unrecorded log): it can show sign-in addresses, so it is never saved or loaded, a snapshot saved by an older daemon is deleted when the account's next login starts or the account is deleted, and an attach after the login PTY has exited replays an empty screen. **Each web terminal keeps its viewport position** (2026-08-21): leaving a session, detaching its hidden viewer, and replaying the canonical snapshot on return no longer forces a deliberately scrolled-up terminal to the bottom. Browser-window state keyed by PTY identity restores the same retained buffer line after replay and across workspace remounts; a terminal that was already at the bottom continues following newly appended output. Refit/resize preserves the same distinction. Initial fitting and scroll events from an empty newly mounted xterm cannot overwrite saved state before the first snapshot has finished replaying. **Top-anchored TUI scrolling retains transcript rows** (2026-08-24): xterm 6.0.0 implements `CSI S` by deleting rows when a scroll region starts at row 1, unlike the equivalent line-feed path; agent TUIs use that command while streaming beside a fixed input panel, so lines intermittently vanished from scrollback. Puddle applies the narrowly scoped upstream fix to both the live browser emulator and the daemon's exact-pinned headless emulator, keeping live output and later attach snapshots identical; regions with a non-zero top margin keep native xterm semantics. **Live output is frame-batched** (2026-08-14): the gateway coalesces the tiny chunks from a chatty TUI into at most one message per ~16 ms (or 64 KiB), and the web viewer independently coalesces messages to its next animation frame for compatibility with older daemons. Bytes and order are unchanged, output is flushed before exit/detach/replay boundaries, and the cap bounds pending memory. This prevents a 100-redraw/s Codex session from growing xterm's write queue faster than the browser can paint, which delayed echoed input and could leave a synchronised redraw blank mid-frame. **Device queries get exactly one answer** (2026-08-10): every viewer is a full terminal emulator (web xterm, or the user's own terminal under `puddle attach`) and each auto-answers a program's `ESC[6n` cursor-position / `ESC[c` device-attribute / DECRQSS queries independently — the program reads one reply and the rest landed in the shell's input line as junk keystrokes. The gateway keeps one **answering viewer** per (stream, term) — the most recent attacher/resizer, i.e. the viewer whose grid won the PTY size, so its cursor reports are the authoritative ones — and strips reply-shaped sequences from every other viewer's stdin (`ws/device-replies.ts`; typing never matches the reply shapes, with modified F3 as the one documented exception, deliberately let through). With a single viewer nothing is ever stripped, and the role falls to the most recent remaining viewer on detach. A PTY has exactly one size: the most recent `attach`/`resize` wins, and the daemon delivers the resize (SIGWINCH) so full-screen agent TUIs redraw at the new size — smaller concurrent viewers scroll rather than reflow. **The focused viewer re-claims the size** (2026-08-10, tmux's `window-size latest`): clicking into a terminal refits and re-sends that viewer's dims, so the geometry follows the window actually in use — before this, a second window's re-attach shrank the PTY under the first, which then faithfully rendered the TUI's small-screen redraw as a blank bottom/right until a page reload re-asserted its dims (a same-size re-assert is a no-op end to end: no SIGWINCH). **The web viewer uses xterm's built-in renderer** (2026-08-14): the optional WebGL addon was removed after context loss and silent backing-store eviction repeatedly blanked working terminals and recreating the same renderer on reload reproduced the failure. A foregrounded viewer still refreshes every row after one animation frame; this recovery does not resize or clear the renderer, so it introduces no blank intermediate frame. Genuine geometry changes remain ResizeObserver's responsibility. **That size outlives the PTY** (decision 2026-08-04): the daemon remembers the last size asked for per (stream, term) — whether or not anything was live to receive it — and starts the NEXT PTY on that stream at it, falling back to 120×32 when no viewer ever sized it. A resume or an account migration replaces the process under an already-attached viewer, and nothing re-sends the size then (no fresh `attach`, no container change), so a fixed default left the new agent drawing to a screen that was not there. The web side closes the same gap from its end: a terminal refits, repaints, and re-sends its size whenever its cell size changes (the terminal font-size setting resizes the CELL, not the container, so no ResizeObserver fires) or whenever the status feed reports its session going from a dead status back to a live one — which only a fresh process can do. Snapshot replay ends with a full viewport refresh and is **render-only from the viewer's side**: recorded terminal state may contain the query sequences programs once emitted, and re-parsing them must not re-answer them — the viewer's own OSC side effects (colour queries, clipboard writes) and xterm core's CSI auto-replies (`ESC[6n` cursor-position reports, device attributes), which surface through the same `onData` event as typing, are all suppressed while a replay parses. Un-suppressed, every re-attach typed the stale answers (`^[[37;143R…`) into the shell's input line as junk keystrokes (fixed 2026-08-10). The browser's terminal scrollback defaults to 20,000 lines (2026-08-14, migrating the exact old 5,000-line default): wrapped carriage-return progress such as `tqdm` can otherwise consume 5,000 rows and evict everything above it during one training run. **The URL binds to one project, the workspace to the profile**: routes are `/` (project dashboard), `/project/:id` (the workspace — navigator, terminals, editor), and within it `/project/:id/session/:sid` (the active session). Diff and History are left-navigator modes (§8), not routes. The centre tiling area is ONE surface per profile (§11 reload semantics): navigating between projects keeps the same workspace, with only the URL-bound session (and the left sidebar's binding) changing. Everything is deep-linkable, so reloading a window (or opening it on another laptop) lands back in the same state.

**Parked viewer retention** (2026-11-05): each browser window keeps the three most recently parked terminal viewers warm. Other offscreen viewers become eligible after one minute detached; captures run serially, at least one second apart. Never-visited parked tabs do not allocate an xterm. A successful capture retains the full local transcript as UTF-8 bytes in component memory, then disposes xterm, addons, handlers and observers while preserving the stable portal container. Returning restores the original grid and viewport before fitting the current pane, then waits for the existing canonical replay before accepting input. Disconnected and confirmed-exited local transcripts remain readable and copyable. Captures never enter persistent browser storage or the network. Selection, open find controls, alternate buffers, OSC 8 links, unfinished synchronised output, capture failure and snapshots over 8 MiB keep their live viewer; the three-view limit is therefore a soft budget, never permission to truncate history. User-selected scrollback, dirty editor buffers and visible offline mobile terminals are unaffected. Closing the last tab releases either representation. The pinned serialiser’s omissions are guarded and covered by real-browser replay tests; re-evaluate those guards when upgrading xterm.

**Observe attaches and warm terminals** (28.46, chat mode C6): an `attach` either claims the PTY's size with `cols` and `rows`, or observes with `observe: true` and no size. An observer gets the replay and live output and may type, but the daemon never resizes the PTY for it, on the legacy PTY path or through an independent owner, and it answers device queries only when no sized viewer is attached. Its replay carries the PTY's `cols` and `rows` when the daemon knows them: for an independent owner, the size its live state reports when the daemon inspects it just after the snapshot. Without a connected owner, or when that inspection fails, the replay carries no size and the browser keeps its own grid. A web terminal whose container has no size (a hidden pane) attaches as an observer on a 28.46 host, shows the replay at the PTY's own grid, and claims the size only at its first real fit. Hidden again, it yields the size, so a later re-attach observes again. A session tab shown as a chat keeps its terminal warm: the pane's active chat tab stays attached and unpaused in the hidden parking area with its input encoder registered, while background tabs still pause. Whether a warm observer follows a resize another viewer makes later was not checked: no message tells viewers about a resize. Remote leases may observe as well, since observing is narrower than a sized attach.

While a workspace or sidebar divider is dragged, pane frames follow the pointer and clip the live terminal at its previous size. On release, each affected terminal fits its final pane and reports that grid to the PTY. Keyboard divider adjustments fit immediately.

Resize preservation is logical-line-aware, not a raw scrollback-row replay: xterm can insert or remove any number of wrapped rows above the viewport when its column count changes, so the viewer anchors the logical line currently at the top and resolves that anchor after reflow. The anchor remains alive briefly after the PTY resize because an application may react to `SIGWINCH` asynchronously. If it purges and rebuilds the entire scrollback (for example, an inline TUI re-emitting its transcript at the new width), xterm necessarily disposes the exact marker; the viewer then restores the same proportional transcript progress after each parsed rebuild chunk until output settles. User scrolling supersedes the guard immediately, bottom-following viewers remain bottom-following, and alternate-screen activity never overwrites the normal transcript's saved position. The same shared fit path covers pane/window resizing, focus size reclamation, font changes, and keep-alive reattachment for every agent terminal, login terminal, and shell; zero-sized parked containers retain their last geometry and viewport.

**Mouse encoding survives replay** (2026-09-25): attach and disk snapshots preserve the emulator's selected SGR cell or pixel encoding independently of mouse tracking, including when tracking is temporarily disabled. The pinned xterm serialiser saves tracking but omits encoding, so the daemon appends the encoding from its canonical emulator through one shared serialisation path. Without it, replay silently changes SGR wheel and drag reports into legacy binary input, which the web viewer does not forward. This restores fullscreen Codex scrolling and selection without changing agent launch flags or mouse ownership. Encoding changes and terminal resets follow xterm's own state; legacy snapshots cannot recover encoding that was never saved, and require the application to enable it again (normally on resume).

Independent runtimes publish the existing session `status` feed after committing
observations and confirming the owner's placement binding and acknowledgement.
Unchanged observations do not repeat the status event. A live status after exit,
interruption, or attachment to recorded history makes the browser reattach the
main terminal to its current owner/generation on the existing socket, then await
canonical replay before forwarding input or deferred geometry. Input is never
queued across replacement. Auxiliary shells are not recreated by session restart
and are not reattached by that status transition. A fully restored viewer with a
confirmed terminal exit retains its transcript when its owner disconnects; it
does not close the shared browser socket. Queued/in-flight resize failures after
that confirmed exit are harmless, while uncertain input, unexpected live-owner
loss and incomplete snapshots still require recovery. These rules are shared by
all agent adapters and plain terminal sessions.

**Slow connections**: the daemon negotiates standard WebSocket per-message deflate
before terminal traffic crosses the SSH tunnel. Compression uses level 1, a 1 KiB
threshold, no context takeover in either direction and bounded zlib concurrency;
older clients retain ordinary uncompressed messages. JSON API responses of at least
1 KiB negotiate gzip after authentication, excluding errors, files, SSE and forwarded
applications. The browser bridge propagates socket backpressure independently in
each direction at 256 KiB/64 KiB high/low water marks. No terminal bytes or uncertain
input are discarded or replayed by these optimisations.

CLI and desktop check an idle SSH forward's local port binding without opening a forwarded channel each second. Startup and reconnection still require an end-to-end readiness probe. The SSH master carries both private control traffic and application forwards, so Puddle negotiates compression per payload and leaves OpenSSH compression to the host configuration. On SSH hosts with gzip, the embedded bootstrap installer also travels compressed and is fully decompressed before execution. Release tarballs already travel compressed.
For SSH JSON GETs the browser gateway keeps the client's content negotiation by default. A completed gzip JSON transfer of at least 128 KiB averaging at least 100 Mbit/s from request start permits one identity-encoded JSON read within ten seconds on the same authority generation. Subsequent qualifying compressed transfers can renew the allowance. Slower bulk reads clear it. Application proxies, file transfers, terminal traffic and explicit encoding preferences keep their own negotiation. Measurements use existing traffic.

Routine focus-aware polls use successful API GET completion times (including body
delivery) to add an interval floor of four request durations, capped at 30 seconds;
existing slower intervals remain intact. The estimate reacts immediately to slower
reads, decays towards faster reads, expires after a minute without observations and
resets on remote host selection. It measures request cost, including host work, not
pure bandwidth. It adds no probes and never delays explicit actions or terminal
input. Mobile status/title pushes patch cached sessions directly; its safety poll
waits for the previous read to finish. Encrypted relay terminal framing remains
unchanged; connector-to-daemon loopback traffic disables compression because the
connector would decompress it before encryption. Authority participation cadence
and expiry are unchanged.

A return to the window reads only what asks for it by name. The query client's
default is `refetchOnWindowFocus: false`. WebSocket events and the client's own
invalidations keep most queries current, and the first connection after an outage
reads sessions, project details, the project catalogue and accounts again, with the
agents list, compilation capabilities and config a replaced daemon may answer
differently, and every query whose read failed. Only an open view reads. Lists
that only Puddle's own actions change (profiles, settings, accounts, repositories,
projects, scratchpad, layouts, config and compilation settings) are invalidated
through `lib/queries/window-invalidation.ts`, which also tells every other window
on the same origin over a BroadcastChannel, so they read the change at once. A query
opts in to a focus read only when nothing tells it of a change, such as an open
file or folder, the Git index and commit history, the machine-shared local sync
store, huddle definitions on disk, and the projects, repositories and accounts
another frontend or the CLI may change. `docs/acceptance/responsiveness.md` lists every opt-in with its
reason, and a unit test keeps that list and the code in step. Polled queries stretch
twelvefold (or stop, for the storage banner) as soon as the window loses focus. On
focus, or when a hidden tab becomes visible, each polled query whose focused interval
has run out reads at once and every other restarts its timer at the focused rate. A
window held offline because Puddle is stopped is left alone.

Project lists retain a validated browser-local presentation cache: at most 16
lists/1 MiB in total, 256 KiB/2,000 projects per list, expiring after seven days.
Remote keys bind service, account, registration and pinned peer; local/SSH keys
bind the native host identity or frontend origin and launch target. Profile lists
remain separate. Cached lists are immediately stale and refresh normally; they
grant no authority and do not include session activity. Remote catalogue navigation
appears before repository/session/order/release-note reads settle, survives transient
connection loss and is cleared on pairing/rejection or forgetting the pairing.

Application 28.35 adds `GET /api/projects/catalogue` with the existing optional
profile filter, returning project metadata, repository paths, per-project active
session counts and saved project ordering in one response. Count reads stream
only id/project/status columns, overlay pending runtime observations, and never
load full session/native metadata or probe worktrees. Remote leases force their
own profile; the connector explicitly allows this GET and advertises its support
through `remote_project_catalogue` in version metadata. Both dashboards use the
compact response on capable peers, and old peers retain progressive reads. Remote
catalogue views retain counts and paths rather than full session/repository arrays;
release-note checks run separately at most every five minutes. Desktop status
changes coalesce catalogue invalidation, ignoring activity-only repeats and leaving
an in-flight read intact. Navigation, pairing and authority checks remain separate.

Successful local/SSH JSON GET responses between 4 KiB and 1 MiB support standard
private HTTP revalidation. Weak SHA-256 ETags describe the uncompressed content;
every read still runs authority, admission and the route before it can return a
bodyless 304. Browsers restore their cached representation transparently. Responses
vary by Authorization and Accept-Encoding, always require revalidation, and respect
existing cache policies/validators. Tiny replies avoid validator overhead; large
responses retain streaming beyond a bounded prefix plus one source chunk. There is
no server response cache. Files, SSE, errors, mutations and profile-scoped relay
projections are excluded. This saves repeated bodies, not the round trip or host
work needed to establish current content.

Shared worktree queries (files, tree, search, diffs, Git status, baselines and
history) and ordinary host/session catalogue reads pass their query cancellation
signal through HTTP or encrypted relay requests. Losing the last observer stops an
obsolete read; another observer of the same query keeps it alive. Explicit writes
retain their existing delivery semantics. This releases transfer capacity on view
changes without delaying the next view or queuing user actions behind a poll.

Headless checks under `web/test/performance/` cover delayed project catalogue
navigation, shared-reader cancellation and real Chromium HTTP revalidation. The
HTTP check uses built daemon middleware in an isolated ephemeral server; it does
not start an installed daemon. The other checks use the UI-only preview selected
by `PREVIEW_URL`. The 100-session catalogue fixture transfers 3,334 bytes for all
project summaries versus 62,601 bytes for session records alone, and verifies that
summary reads never call the full session-list path.

The regression fixture in `packages/daemon/test/pty/ws-compression.test.ts` measures
actual WebSocket bytes and exact output through throttled loopback links at 64 kbit/s,
512 kbit/s and 10 Mbit/s. This is controlled transport evidence, not a guarantee for
all workloads: large initial snapshots, sustained output beyond link capacity,
concurrent file transfers and lossy/high-latency SSH links still require real-host
acceptance. There is no browser acknowledgement window or terminal delta replay.

### Connection authority (protocol 18.0)

Shared schemas in `api/connection-auth.ts` define host control (`open`, explicit-resource `renew`, `close`, and from application 28.62 the Windows-only `shutdown`), delegated authority/inspection replies, browser bootstrap, proxy grants/exchange, launcher invitations and shutdown, frontend status and authentication errors. Windows clients send a `challenge` with host control and launcher requests and believe a reply only when its `proof` is the home's `ipcProof` (scope `host`, or `launcher-pipe:<path>` for the launcher); POSIX frames carry neither field. A Windows daemon accepts `shutdown` once ready, stops as SIGTERM would while runtime owners keep running, closes its control pipe last and exits 0. One that finds the pipe already served exits 75. `api/frontend.ts` defines refresh correlation. Browser APIs include `POST /frontend/remote/registration` (protocol 20.0, authenticated read-only service polling), `POST /frontend/bootstrap`, `POST /frontend/logout`, `GET /frontend/status`, `POST /frontend/proxy-grant`, `POST /frontend/refresh` and `GET/PUT /frontend/local-sync`. Proxy invitation exchange is `POST /proxy/:sid/:port/_puddle/exchange` on the isolated application origin. Error codes distinguish `browser_rejected`, `upstream_expired`, `upstream_unavailable` and `protocol_mismatch`.

The daemon WebSocket first receives `{t:'auth', token, resource}` and acknowledges `{t:'authenticated'}`. Browser WebSockets send their frontend credential without a resource id; the bridge supplies a fresh resource and current connection token upstream. HTTP uses the connection bearer and `X-Puddle-Resource` for renewable streams. Neither browser credentials nor data tokens admit host-control requests.

### Host Shut down (protocol 28.57)

Shut down stops every session, the daemon and remote access on a host after showing what is running. The design is `docs/roadmap/shutdown.md`. Closing a tab or window, Ctrl+C, `puddle kill` and `puddle refresh` do not change. The daemon half, the host helper, the frontend route and the dialog are built (§10 and §12 describe the browser's side).

The daemon serves it only over private host control, as `{t:'host-shutdown'}`, on a host-wide local/SSH channel. A profile-scoped or remote maintenance channel is answered `rejected`. There is no `/api` route, and the connector has none either.

- `review` lists each live runtime owner with its kind, title, status, whether it is working (an agent running or starting, or a terminal with a foreground agent hint), its huddle lifecycle and any blocker (`unavailable`, `unsaved`, `stop_pending`). It adds counts of daemon-owned work, the installer's supervisor marker and whether the connector socket answers. It inspects owners over their existing connections, at most four at once, and an owner that has not answered after 3 s is `unavailable`. It never starts a process. Its fingerprint covers the runtime inventory and each owner's stop impact, not turn status.
- `stop-sessions` takes the review's id and fingerprint, an attempt id and the exact working sessions the owner was shown. The daemon reviews again and answers `changed` on any difference. It then accepts one attempt, held in memory, and stops owners one at a time through the ordinary reviewed stop: huddles, then agents, then terminals. Each stop persists its intent before its single send and is never repeated. At dispatch it refuses, as `unconsented_work`, an agent that is now running or starting or a terminal that now runs an agent, unless its id was consented. It refuses a huddle the same way when a live agent it spawned is working without consent, because the huddle's Stop may stop that agent through its cleanup. A stopped agent or terminal gets the `killed` event. An owner found exited is `stopped` only after a stop request, otherwise `changed`. Owners with a blocker are left running. After acceptance the attempt's own authority carries the loop, so the requesting channel closing does not stop it.
- When every owner stopped, the daemon raises a launch fence: new launches answer 409 `host_shutting_down`. Launches already admitted settle first, and any owner they created is reported as `launched_during_shutdown` and the fence lifts. The fence has no timer. Abandon lifts it, and so does the attempt's channel closing, before or after `services-stopping`. A channel that closes after `services-stopping` while the daemon is still running also sends `host-stopping-cancelled`. A launch admitted after that is detached and adopted at the next start, like any daemon stop.
- `services-stopping`, only on the attempt's own channel, sends WS `host-stopping` to host-wide viewers. `abandon` lifts the fence and sends `host-stopping-cancelled`. Before `services-stopping` it is accepted from any host-wide channel. After it, only the attempt's own channel may abandon, because the services step may already be stopping the daemon. Remote leases receive neither.
- `exit-daemon` (shut down P4) is how a daemon no service manager supervises is stopped. It is accepted once, only on the attempt's own channel after `services-stopping`, while the fence is held and the daemon is not closing. The installer marker must be `nohup`, and `puddled.pid` and `runtime.json` must both name this daemon's own pid. Anything else answers `rejected`. The daemon replies first, then runs the same close as SIGTERM, so independent runtimes keep running. An accepted exit is never withdrawn by `abandon`, and no command sends it again.

Stopped sessions stay exited and are never resumed automatically. A stop request also restarts runtime discovery's backoff, so a clean owner exit is seen on the first 1 s retry and sequential stops each confirm within their 15 s window.

The services step runs outside the daemon, through the selected host helper (`host-update.mjs`), as `--start-daemon` does. It is offered for systemd and launchd hosts, and from P4 for hosts whose installer chose `nohup`. A `none` marker records no way to start the daemon again, so it is never offered there.

- `--inspect-shutdown --attempt <id>` is read-only. It takes the update coordinator and execution claims and the installation lock without waiting and releases them. It refuses with `busy` (a held coordinator claim or installer), `update_in_progress` (a held execution claim, a dispatched update that is not finished, or an update or recovery worker that has not ended), `removal_in_progress` (a removal or purge record), `unsupported_supervision` (a `none` marker, or no matching service manager), `service_unknown` (the daemon's service, matched to the PID in `runtime.json`, or the connector cannot be identified exactly, or on a `nohup` host `puddled.pid` and `runtime.json` do not name one daemon that still holds its controller claim) and `attempt_exists`. A staged or approved update that was never dispatched does not refuse. This is startup's criterion, not removal's stricter one. When the attempt's journal exists it reports the journal and probes the services instead, and never sends a stop.
- `--stop-services --attempt <id>` holds the same exclusion, repeats every check and records the attempt in `~/.puddle/shutdown/attempts/<id>.json` (mode 0600, at most 16 KiB) before anything is stopped: the kernel boot identity, the exact connector and daemon services and the actions `stop-connector`, `stop-daemon` and `restore-connector`. The connector actions are left out when no connector runs. It then names the attempt in `latest.json` and keeps the eight newest journals. Each stop is marked started in the journal before its one `systemctl --user stop` or `launchctl bootout`, and is never sent again, even after a lost reply. A stop that its own definition and service checks refuse before the command is recorded as `skipped`, so it never reads as a stop that was sent. The connector counts as stopped when its service is stopped and its socket no longer answers. The daemon counts as stopped when its service is stopped and its daemon-controller claim can be taken, which proves it drained and exited. Each proof is awaited for up to 15 s. If the connector is not proven stopped, the daemon is not stopped. When the helper ends with the daemon stop never sent and the connector proven stopped, it starts the connector again at once, with the same checks and journal as the restore below, because no explicit start will follow while the daemon runs. When a new attempt finds the connector stopped and the latest attempt, in the same boot, stopped it and never restored it, the new journal carries that connector and its restore. Nothing is disabled: both services stay installed and enabled.
- On a `nohup` host (P4) no command is run and no process is signalled. The first `--stop-services` records a journal with `daemon` null, the reviewed pid as `detached_pid` and one action, `stop-daemon`, marked started before the engine sends `exit-daemon`. A second call sends nothing. It waits up to 15 s for the daemon-controller claim to be free, read under the same exclusion, and only that proof marks `stop-daemon` finished. Otherwise the daemon is `unconfirmed` and the journal stays started. `--withdraw-exit --attempt <id>` records that the engine never sent that exit, because the first reply was lost or the daemon refused it: under the same exclusion, a detached journal whose `stop-daemon` is started and whose controller claim is still held marks it skipped, so observation reports the daemon as running. It sends nothing, and on any other journal it only observes. A connector there was started outside Puddle, through `puddle remote run` under the user's own supervisor, so it is reported from its socket and left running, with no stop or restore planned.
- The output is a private JSON line for the CLI, with the action states and the connector and daemon states. It never carries paths, PIDs or service definitions, and errors print one fixed line. Application 28.64 adds the supervisor values `windows_task` and `windows_detached`, the action `stop-supervisor` and a bound of four actions, for a native Windows home. The daemon's own review is unchanged and still reports a Windows home's supervisor as `unknown`, because CLIs from 28.57 parse it strictly. The frontend's `daemon_stop` gains `windows` and its review an optional `windows_start` (`sign_in` or `launch`).
- On a native Windows home (28.64) the helper's verbs take the same update claims with `bin\.install-lock`, read the selected release through its junction and accept only the `task` and `detached` markers. `--inspect-shutdown` asks the resident supervisor `daemon` once and requires a proven contract 2 answer that is neither stopping nor contained, with its creation time, a running daemon whose pid and creation time match `daemon-process.json`, and a host pipe answering with the home's proof. A connector the supervisor runs is stopped. One another process serves is reported `running` and left alone, and with nothing serving the remote pipe it is `absent`. Any other answer refuses with `unsupported_supervision` or `service_unknown`. Inspection lists the actions a stop would plan, with no journal. `--stop-services` reviews again under the same exclusion and writes a format 2 journal (the marker, the supervisor's and the daemon's pid and creation time, and whether the connector is supervised) before anything is sent. `stop-connector`, `stop-daemon` and the supervisor's own `shutdown` (the action `stop-supervisor`) are each recorded as started, then sent once to the same reviewed supervisor. Proof is the supervisor's stopped state and an absent remote pipe for the connector, its stopped daemon with an absent host pipe and a free daemon-controller claim for the daemon, and both pipes absent with the reviewed supervisor gone from the process table for the supervisor itself. `accepted` is never read as a graceful exit. A lost reply is observed for 15 s (60 s for the supervisor) and never sent again. A survivor stops the sequence, and a supervisor that does not exit leaves `stop-supervisor` started with the daemon reported stopped. A supervisor that cannot be asked before that send (it no longer answers as reviewed, or the host state changed) leaves `stop-supervisor` planned, never skipped. A stop proven by observation stays proven when the journal's own recheck before it records `finished` fails (a transient selector or update ledger read): the daemon or connector reads as stopped, its action stays started, and nothing further is sent, so `stop-supervisor` stays planned. A supervisor exit proven when that recheck fails is reported as a finished `stop-supervisor`, while its journal action stays started. Observation of a recorded attempt writes nothing, but under the exclusion it reports `stop-supervisor` finished when the reviewed supervisor is proven gone with both pipes absent: a started one always, a planned one only when the daemon is proven stopped too. The result has no supervisor field, so `stop-supervisor` in any state but `finished` means the supervisor is not proven gone and the stop is incomplete. Nothing is killed. `--withdraw-exit` only observes there, and the connector has no restore: the supervisor starts it again from its marker when it next starts. While the supervisor stays resident after a finished `stop-connector`, Start Puddle sends only `start-daemon`, so remote access stays off until the supervisor next starts.
- The CLI (P5b) answers `daemon_stop: windows` only for a local transport to a Windows host, a daemon of 28.57 or later, a selected release of 28.64 or later (its `HOST_CAPABILITIES.json`), and a `task` or `detached` marker read with the Windows rules from this machine's home, never through the transport. Every other Windows case answers `unsupported`. Over SSH the frontend reads the daemon's `GET /api/host` platform before the marker, once the tunnel exists, and a `win32` host is never offered a stop or sent a POSIX read. A failed platform read answers `unsupported` with no marker read, and is asked again at the next read. The helper's verbs run as argv to the selected release's `node.exe`, hidden and with no shell, with the same timeouts and 4096-byte output bound as on other hosts, and never below 28.64. The review carries `windows_start` from the helper's `windows_task` (`sign_in`) or `windows_detached` (`launch`). A helper that refuses, cannot be read or reads no Windows marker turns the review's `daemon_stop` into `unsupported`. The Remote access step shows only when the helper planned `stop-connector`. A daemon proven stopped whose `stop-supervisor` did not finish ends `incomplete` with the daemon in `stopped` and nothing more in `not_stopped`, because the progress items have no supervisor. That frontend then counts the daemon as stopped, and sends no `abandon`. A daemon not proven stopped sends `abandon` once, as on other hosts. A lost helper is observed through `--inspect-shutdown`, never stopped again. Start Puddle reaches `--start-daemon` through the ordinary launch, which starts the supervisor once and refuses while a supervisor still answers `stopping`. A connector the helper reads as `running` but planned no `stop-connector` for, because another process serves the remote pipe, reaches the review as `running` with `connector_kept: true` (28.65), so the dialog shows no step for it and says it keeps running.
- The web (P5c) offers the `windows` kind from a daemon of 28.64 or later. §12 describes its wording.

The next explicit start (`--start-daemon`) starts the connector the latest shut down stopped, once, after the daemon's start command and inside the same exclusion. It skips the restore and records it as `skipped` when the kernel boot identity changed or is unknown (boot or login started the enabled connector), when the connector already runs, or when its definition changed. A restore whose reply was lost is not tried again. A failed restore never fails the start. An unreadable `latest.json` or attempt journal is read as nothing to restore. `--start-daemon` now prints `{connector_restore}`: `none`, `restored`, `not_needed` or `failed`. The CLI reads at most 1 KiB of it and ignores anything it cannot parse. Launch, upgrade, `puddle install daemon` and Start log `restored` as remote access started again, and `failed` as a warning that remote access may still be stopped until the next boot or login. The frontend a start launched also reports `restored` or `failed` on `/frontend/status` as `connector_restore`, until its next accepted shut down.

On a `nohup` host `--start-daemon` asks no service manager. Under the same update, installer and controller exclusion and the same startup checks, it releases the controller claim once and starts `bin/current/puddled` detached, as `install.sh` does: its own session, no inherited descriptor and output appended to `logs/puddled.out.log`. It refuses first when `puddled.pid` and `runtime.json` name the same pid and that process still exists (read from `/proc` on Linux, and counted as existing elsewhere), since such a daemon may still be starting. After the start it keeps the update and installer exclusion, for at most 60 s, until `runtime.json` names the new pid and the controller claim is held, so a second start cannot race a daemon that is still booting. Only then does it write the new pid to `puddled.pid` (mode 0600) and print `{connector_restore: 'none'}`. A daemon that exits first, or does not take control in time, fails the start with no pid written and is never signalled. It never starts a second daemon beside one that holds the claim. Before P4 a Start on such a host failed in the service inspection.

The frontend runs the whole action through `/frontend/shutdown`, beside `/frontend/updates`, behind the same exact Host and Origin check and browser authority. The engine is `cli/src/lib/host/shutdown/`. It is not a close path: nothing else calls it, and closing the frontend still leaves Puddle running.

- `GET /frontend/shutdown` answers the daemon's review with `daemon_stop`. It also runs the helper's read-only `--inspect-shutdown` with a throwaway attempt id, so an update, a removal or a held installer shows as `refused` before anything is confirmed, and the connector shows as stopped when the helper sees it so. At most two reviews run at once.
- `POST` with `{review_id, fingerprint, attempt_id, consented}` first repeats the helper's check. A refusal answers 409 `shutdown_refused`, and its reason is then readable at `GET ?attempt=<id>`. The engine then opens its own private host-control channel and sends `stop-sessions`. It answers 202 `{attempt_id}` only once the daemon accepted. Until then the browser's request and the frontend's own host connection own the channel: a closed browser closes it, and so does that connection dropping or being replaced, and nothing is stopped. Every read and mutation requires that connection ready and unchanged since the request began, and answers 503 `shutdown_unavailable` otherwise. Only one mutation runs at a time (409 `shutdown_busy`).
- After acceptance the engine reads the attempt's status once a second for five minutes, then every 30 s, on that same channel. When every session stopped it sends `services-stopping`, then runs `--stop-services` once. On an SSH-attached host it suspends the attached daemon and stops it through its own SSH command instead. On a `nohup` host it runs `--stop-services` to record the stop, sends `exit-daemon` once on the attempt's channel, then runs `--stop-services` again only to prove the exit. A lost first reply sends no exit. After its observation the daemon is reported as left running with `changed`, unless the helper had refused first, which keeps the refusal's reason. A refused exit ends the attempt as `changed` too, with nothing proved or resent. In both cases the engine runs `--withdraw-exit` once, so the journal never shows a stop that was not sent. A lost exit reply is still followed by the proof, since the daemon may have accepted before closing. Its steps never include Remote access. The channel stays open until the services step has ended, because its closing lifts the daemon's launch fence. A rejected `services-stopping` ends the attempt with nothing more run, and so does a channel lost with its reply, since the daemon then lifted its fence. The helper is given six minutes, more than its own bounded commands and proofs take. Over SSH a timeout ends only the local client, so a lost helper reply is observed with `--inspect-shutdown`, at most six times 10 s apart until its journal has settled, and never followed by another stop. A helper refused before it runs any command, because the selected release cannot be read or has no Shut down verbs, recorded nothing: the daemon is reported left running with `changed`, with no observation and no withdrawal. When the daemon is not proven stopped, the engine sends `abandon` once on that channel. If the connector it stopped is then still stopped with its restore planned, the progress carries `connector_restore: 'pending'`: nothing starts it again while the daemon runs, so remote access stays off until Puddle is next started after a shut down, or the host restarts.
- `GET ?attempt=<id>` answers the progress from memory and reaches no host. It is 404 `shutdown_unknown` for an attempt this frontend never started, and 503 `shutdown_unavailable` without detail when the daemon was lost mid-attempt, since what stopped is then unknown. The engine keeps its last eight attempts.
- `POST {abandon}` withdraws an earlier attempt. It answers 409 `shutdown_services_started` when this frontend saw that attempt's services step begin. Any other rejection, for example an attempt the daemon no longer knows after a restart, is 409 `shutdown_changed`.
- `/frontend/status` gains `daemon_stop` (`service` for systemd and launchd, `attached` for an SSH-attached daemon, `detached` for a `nohup` marker, `unsupported` for any other host or a daemon older than 28.57) and `stopped_on_request`. Once the daemon is proven stopped the frontend pauses its own host-control client, so it opens no channel. `?probe=1` makes one connection attempt when stopped, and a ready connection resumes the client and clears `stopped_on_request`. Application 28.65 adds an optional `supervisor_left: true`, set beside `stopped_on_request` when this frontend's last Shut down proved a Windows daemon stopped but not the exit of the home's supervisor, and cleared with it. The status object is not strict, so an older page drops the field. The supervisor marker behind `daemon_stop` is read once per host connection, when it becomes ready, and a failed read is not kept. On SSH, while `stopped_on_request` is set or the attached daemon is suspended, a reconnected forward is ready once its local listener accepts: it never probes or restarts a daemon stopped on purpose. A probe or restart that throws counts as a forward that is not ready.
- Errors carry only the route's own code. Helper and SSH output never reach the browser. The Vite development gateway does not offer the route.

The browser (`web/src/features/host-shutdown/`) reads `/frontend/status` once and again only after its socket reconnects, never on a timer. The dialog makes one `GET /frontend/shutdown` per opening, with no cache and no retry, and reads `?attempt=<id>` once a second only while it shows an attempt that has not ended. Mutations are never retried or queued for a reconnect. The socket's `host-stopping` and `host-stopping-cancelled` notices reach the stopped store through `wsManager.onHostStopping`. A window that dropped after the notice, or whose drop outlasted the banner's grace, makes one status read of its own frontend: `stopped_on_request`, or a notice with upstream not ready, means stopped, and `supervisor_left` from that same read marks a Windows supervisor that did not exit, so every window and every reload knows it, not only the one whose dialog followed the attempt. A ready upstream forgets the notice. A stopped window calls `wsManager.suspend()` and holds React Query offline, so it makes no request at all until Start or the visible probe (§10).

### Self-hosted remote surface (remote protocol 5)

Application protocol 26.0 and remote protocol 5 add separately host-approved device
maintenance. Update the service, application and host connector together. Existing
registrations and pairing approvals remain; none gains maintenance automatically.
Historically, application 24.0 renamed `Session.agent_mode` from `scripted` to
`headless`, accompanied by remote protocol 4.

The remote dashboard and Settings expose **Pair this device**. Its camera scanner
decodes QR frames locally with the bundled JavaScript decoder (including browsers
without BarcodeDetector), or accepts a pasted pairing link. Links must target this
application's `/remote/pair` route and carry a schema-valid invitation for this
service that has not expired. Scanning never navigates to the link or creates a
device key: the existing name/host-identity confirmation and exact host approval
follow, using the current app context's IndexedDB identity. Home Screen apps and
Safari tabs can therefore pair separately. Invitations remain tab-scoped until
used or dismissed, and expiry is checked again on confirmation. Camera access
starts only on an explicit scan action, requests no audio, bounds frames to 960
pixels on their longest side and decodes at most five frames per second. Camera
startup times out after twenty seconds; cancellation, success, failure, page hiding
and late permission replies release the tracks. The application response allows
only its own camera access; sandboxed file previews deny it. Web Settings no longer
creates host registration codes; desktop Settings → Remote & Sync remains the
registration entry point. The existing service/CLI registration API is unchanged.

The service owns `/api/auth/*` through Better Auth, `GET /remote/config`, `GET /remote/me`, `GET|POST /remote/hosts`, `DELETE /remote/hosts/:id`, authenticated `POST /remote/desktop-registration`, and machine-only `POST /remote/register`, `POST /remote/registration-status` and `POST /remote/unregister`. WSS `/remote/browser` requires a verified service session (plus optional MFA) and exact application Origin; `/remote/connector` and `/remote/pipe` require the host's routing credential and reject browser origins. The service never accepts a daemon token. Browser and connector use Noise XX with pinned host identity and a prologue binding service, host, protocol and connection id. Service login is insufficient to acquire host authority.

Desktop registration adds a five-minute browser approval of a public SHA-256 challenge. The initiating frontend holds the random 256-bit verifier in memory; only the challenge, host label, application/service origins and expiry enter the application URL fragment. The application strips the fragment before OAuth and retains only this public request in tab-scoped session storage. A verified account with any required MFA explicitly confirms the matching request identifier. The service validates its own application/service origins, bounds expiry and host/account registration quotas, and stores only the hash. Machine-only status polling proves knowledge of the verifier without consuming it or revealing account credentials; the connector redeems it once through the existing machine-only exchange. Used challenges remain until expiry to reject duplicate approvals, including after host deletion. Expired abandoned hosts are pruned. Service state version 2 adds this bounded handoff table without modifying existing registrations. Host identity keys are generated on the host and browser grants still require separate approval.

Shared schemas in `shared/src/remote/` own framing, pairing, device administration and service responses. The connector's explicit route table (`connector/src/policy.ts`) permits configured project/session discovery and lifecycle, placement terminals/shells, and read-only file/Git inspection; all other operations are denied. It constructs only fixed loopback daemon requests. Browser-supplied credentials, headers, arbitrary upstreams, account login/home streams, general transfers, Git mutations and `/proxy` are excluded. Read-only previews use the bounded `preview-asset` JSON route; raw `media`/`download` routes remain denied. Repository scripts execute only in a sandboxed document without application authority. An approved terminal still has owner-level execution authority.

Protocol 21.2 adds connector-local `POST /api/worktrees/:sid/paste-upload` with strict `start`, `chunk`, `finish` and `cancel` bodies. The connector alone advertises `remote_image_uploads` in the encrypted `/api/version` response; browsers must check it before using the new route. One image per browser connection is staged in memory, capped at 4 MiB, with sequential 64 KiB base64 chunks, exact offsets and acknowledgements. Ordinary requests retain the 256 KiB cap. Uploads expire after 60 seconds idle or five minutes total, and are discarded on cancellation, disconnect or revocation; identifiers cannot be reused. Only a complete upload becomes the existing host-local `/paste` request, with host-owned credentials and a fresh lease check. No destination/root override, partial file or automatic replay is allowed. Cancellation during the final save can leave a completed file, but the browser must not insert its path after cancellation or a connection change. All chunks, preview assets and file metadata use the existing end-to-end encrypted Noise channel. The relay sees routing and traffic sizes/timing, never those payloads.

Protocol 22.4 adds opt-in background notifications without changing remote envelopes or host authority (remote protocol remains 3). `GET /remote/config` optionally advertises `push_public_key`; the connector adds `remote_notifications` to `/api/version` only with a daemon that emits private push signals. Strict connector-local `POST /api/notifications/push` registers or removes a subscription for the exact admitted Noise device; `/api/notifications/test` sends a generic test to that device. Both use the existing participating lease and are denied as daemon operations. Protocol 22.5 adds optional bounded content (conversation title, last-output snippet and project/session ids) to the private `{t:'notify',id}` signal after checking the owning profile’s desktop-notification preference and project mute. Before private dispatch, the daemon prefixes the push title with the project abbreviation (`[ABBRV] Session title`), using the same saved abbreviation or derived fallback as the project rail and live browser alerts, and bounds the complete title to 160 characters. Live events keep the plain session title for native desktop subtitles. An older connector’s explicit rejection retries the legacy id-only signal; uncertain sends are not replayed. It neither opens a daemon stream nor renews browser authority after disconnection. The connector checks enablement and the device’s existing approval/expiry before each send. Revocation and disablement stop new dispatches; push already accepted by a vendor can still arrive within its two-minute TTL.

Machine-only `POST /remote/push/register` and `/remote/push/notify` use the existing routing credential, reject Origin/cookies, and cannot select another host. The service persists private VAPID keys and bounded vendor subscription metadata; it sends an opaque event id, the already-known host identifier and an optional encrypted preview. The browser capability-detects connector `remote_notification_previews` (daemon 22.5) and service `push_encrypted_previews` before exchanging a random per-host/device AES-256-GCM key over the admitted Noise connection. The connector stores this key only in its private device database (version 3); the service registration schema rejects it. Each preview uses a fresh 96-bit nonce and authenticates the host, event and key identifiers as additional data. Only the notification worker decrypts it. The service never receives plaintext titles, snippets, project/session ids or preview keys and never persists previews. Legacy subscriptions retain generic alerts until an opted-in browser reconnects. Removing a pairing or disabling notifications removes browser keys; revocation removes the connector key. Vendor endpoints are restricted to supported HTTPS push providers, requests are bounded and timed out, subscription expiry is capped at 90 days, and 404/410 responses remove dead subscriptions. The service still observes notification timing and device/vendor routing metadata. Tests report vendor acceptance, not proven OS banner visibility. Remote Settings keeps enablement and test results directly below the notification controls, with a Sending… label and progress through host support, subscription lookup, host registration and sending during an explicit test. Tests require a granted permission and a live subscription, reconfirm host registration rather than trusting the local cache, and stop if the connection generation changes. Browser worker-registration and subscription reads have ten-second deadlines; late replies cannot continue a failed test. Successful worker registration is reused within the page, while failures clear it for retry. The settings dialogue uses a shrinkable single-column grid and wraps long account/host labels and account-security controls at phone widths.

The remote settings device opt-in requests permission from a user gesture, subscribes its notification-only service worker, and synchronises each connected paired host independently. Disable/sign-out unsubscribes this browser; host/profile notification toggles and project mutes also apply. The app manifest enables Home Screen installation on iOS/iPadOS. Opted-in push displays while open or closed, independently of the frontend’s focused-delivery setting. Every received push calls `showNotification` to fulfil Safari’s visible-only requirement. Confirmed push bindings suppress duplicate live alerts; matching event tags replace a racing live alert without renotification. A bounded IndexedDB store retains only recent opaque event ids to suppress late live duplicates. Notification clicks focus the app and select the exact project/session, including when a different conversation or host is already open. Cold clicks carry only validated host/project/session identifiers in the app URL; the destination survives login/MFA and requires ordinary pairing/host authority. Missing or archived sessions show an unavailable message rather than selecting an unrelated conversation. A missing key or invalid ciphertext still shows a generic visible alert. Browser IndexedDB stores preview keys and bounded opaque receipts, never decrypted host content. The worker never intercepts fetches or caches host content.

Protocol 21.0 adds host-authenticated registration retirement. `POST /remote/unregister` accepts only the existing routing credential in a strict body, rejects Origin/cookies, and removes exactly the record authenticated by that credential, closing its relay connections. An unknown/already-retired credential is an idempotent 204 with no account or host-id oracle. It cannot select another host, grant browser authority or merge same-named machines.

Each host/profile keeps independent private `remote/profiles/<profile_id>/config.json` (routing credential), `identity.json` (Noise identity), and `devices.db` (SQLite version 2, invitations, grants and opted-in notification devices). One registration per profile may bind to its own remote account and service; multiple profiles connect concurrently through the same daemon. A single supervised connector watches these stores and replaces only the changed profile’s runtime. Profile-specific mutation sockets serialise CLI/frontend writers across processes; device approvals, disablement, reset and deletion affect only that registration. Startup deletes the legacy `remote/config.json`, revokes its grants and queues its relay retirement through the existing cleanup mechanism; old registrations never inherit a profile. The root connector socket excludes a live legacy writer before migration. The service keeps private `remote.db` (routing/registration/MFA confirmation and push-subscription tables (schema version 3), alongside Better Auth's maintained account schema). Invitation/code verifiers are hashed. Invitations expire in five minutes, are reserved atomically for one exact enrolling browser, and require explicit local/SSH or already-paired approval. Browser identities live in IndexedDB scoped to service/account/host. Grants expire at 30 days idle/90 days absolute. Revocation is durable and checked before dispatch. Offline local disable is observed within 500 ms; it never stops an agent.

Protocol 22.0 binds each remote host-control lease to the registering profile, selected on the host before any browser data request. The daemon filters profile/account/project/session/repository discovery, checks direct resource ids and session creation, and filters WS output, status, notices, account updates and catalogue/placement-switch events. Repository branch annotations and worktree choices expose only this profile’s Puddle sessions. Remote protocol 3 records this change in access semantics. Unknown scoped operations fail closed; both the connector allowlist and daemon profile policy require review for additions. Unscoped local/SSH leases retain their existing access. Profile scope is Puddle organisation, not an OS sandbox: placement terminals and explicit directory browsing still have the shared OS user’s filesystem authority.

Each admitted browser gets its own manual-participation host control generation. An encrypted challenge issued every 15 seconds must return once within 15 seconds with explicit resource ids; renewals anchor to issue time and expire after 45 seconds. Existing 30-second rotation and 60-second token expiry remain. Reconnect restores snapshots without retrying input/mutations. Limits, cancellation and request ids live in `REMOTE_POLICY`; overload detaches rather than accumulates. The relay stores account/routing state and bounded transient ciphertext, with no content/access logging. HTTPS app and relay origins must differ under one site; production headers include CSP, framing denial, no-store and nosniff. The static app's distributor is trusted with plaintext and keys, even when transport encryption is enabled.

The offline `puddle --version` inventory appends the bundled connector protocol to the daemon’s protocol, for example `22.0c3`. Release archives carry a separate `CONNECTOR_PROTOCOL` integer alongside the unchanged plain `PROTOCOL` major/minor file. Known historical releases use the offline lookup; unknown connector versions omit the suffix. This display has no role in CLI/desktop compatibility decisions.

### Protocol versioning and compatibility

The CLI (and the UI it serves) and the daemon ship separately from Phase 6, so the communication layer — every REST shape and WS message above — is a versioned contract. Component releases and wire protocols must not be conflated:

- **App version**: each component's npm/tarball semver. `puddled --version` reports that daemon itself; `puddle --version` is the local, offline component inventory — CLI, daemon, and desktop on separate rows, each with its own app version and speaking protocol (or `not installed`; a legacy Linux AppImage whose stable filename predates self-recording is reported as installed with unknown versions rather than guessed). It reads the daemon's release metadata without executing an unknown historical binary, and the packaged desktop records its actual path/version/protocol in `~/.puddle/desktop-install.json`, so moved AppImages remain discoverable. Released versions predating exact component metadata use the immutable historical ledger in `component-versions.ts`. App version alone says nothing about compatibility.
- **Protocol version**: `PROTOCOL_VERSION = {major, minor}`, exported from `packages/shared` — the protocol package. `packages/shared` already holds every REST and WS schema as executable zod definitions; it _is_ the protocol description, and the single source of truth for it. `packages/shared/PROTOCOL.md` documents the bump rules; there is deliberately no second, prose copy of the schema anywhere — prose copies drift.

**Compatibility rule: same `major` ⇒ compatible, in both directions.** Everything within a major is additive-only:

- _Additive (bump `minor`)_: a new endpoint, a new optional request/response field, a new WS message type, a new enum value peers may ignore.
- _Breaking (bump `major`, reset `minor`)_: removing or renaming an endpoint, field, or WS message; changing a type or the semantics of an existing field; changing auth or the WS handshake.

Two wire rules make the additive path safe: receivers **ignore unknown WS message types** and **tolerate unknown JSON fields** (schemas use loose objects where extension is expected). A newer client on an older daemon feature-detects against the daemon's `minor` and hides what the daemon cannot do; an older client on a newer daemon simply never asks for the new things.

**Protocol 16.0** (2026-08-13) adds `locked` to the closed `editorTabRefSchema.view` enum (§8). This is a major bump even though it adds a value: a 15.x daemon validates `ui_state`, rejects a snapshot containing `locked`, and would make every later workspace save fail instead of safely ignoring the value. The major-version handshake therefore upgrades the daemon before the client can persist the mode. Locked-preview scroll positions are transient browser state; they add no REST field, WebSocket message, or daemon storage.

**Protocol 17.1** (2026-08-28) additively adds daemon-host compilation-provider discovery, generic run/mode/status routes, LaTeX inverse SyncTeX, and optional editor-tab `compile_mode`/`generated_by` fields (§8). A newer client hides compile controls below 17.1; older clients ignore the optional tab fields and never call the new endpoints.

**Protocol 17.2** (2026-08-28) additively lets compilation failures carry bounded compiler output and normalised rooted source diagnostics. A 17.2 web client renders an expandable error notification and Monaco markers; older clients continue to show the failure message and ignore the additional detail.

**Handshake** (shared launcher library, on every CLI/desktop launch, before opening the frontend):

- `protocol.major` equal → proceed. App-version skew within a major is normal and silent; `puddle upgrade daemon` remains available but is never required.
- Daemon `major` older → **ask before updating the host daemon** through the existing upgrade coordinator, or the canonical bootstrap for legacy hosts (§10). The prompt identifies the host, daemon version and both protocols. Legacy migration warns about its one-time session interruption; modern hosts explain independent-runtime continuity and require a separate exact review for daemon-owned work that must stop. Desktop offers **Update and connect / Cancel**; the CLI asks `y/N`, including default background launches through a private parent/child IPC pipe. Both shells carry the exact interruption approval through the same coordinator. Approval installs the client-pinned daemon release, reacquires compatible host authority and continues connecting. Cancellation, missing approval or a non-interactive terminal never authorises replacement. `--no-upgrade` aborts before asking. Non-interactive operators can explicitly run `puddle upgrade daemon [user@host]` first, subject to any required interruption review.
- Daemon `major` newer (this host was updated by a newer client elsewhere) → refuse with desktop/CLI update guidance; never offer a daemon downgrade.

A stopped modern installation starts its selected service once and waits for trusted host-only inspection before negotiating compatibility. It neither reinstalls nor acquires ordinary API authority to inspect an older major. An explicitly approved older-major update uses a narrowly scoped private connection: exact inspected outgoing version/protocol, one daemon target and the exact verified staged replacement. It cannot supply application credentials, viewer resources, a gateway, profile or remote authority. After apply admission it only observes; unexpected identity closes the connection permanently. This is an update-authority path, not application protocol compatibility.

The host control boundary rejects incompatible authority with a neutral protocol-mismatch error. `ensureDaemon` routes that failure, including modern hosts, through host-only inspection and the single handshake policy in `lib/connection/handshake.ts`. Inspection reads only session status for the interruption count, without requiring the current full session schema. Failed inspection of a known mismatch never falls through to a blind install. After approval, inspection runs again: a host updated by another client is reused when compatible or refused when newer, without overwriting it. The later authenticated HTTP version check and reconnect checks only verify compatibility; they cannot start another update or replace the authority independently of the frontend.

This is the Docker-daemon model reduced to its useful core: a negotiated, versioned local API — but because the CLI owns daemon installation, we keep exact-major lockstep via confirmed updates instead of maintaining server-side compatibility shims for old clients.

## 7. Terminal UX (links and click-through)

- **Claude Code sessions open in** (chat mode C7): the browser-wide `agentSessionView`, Chat or Terminal, is what an agent session tab shows when it stores no view of its own, wherever the chat is offered (§8). It is stored only once chosen. Until then it follows `DEFAULT_AGENT_SESSION_VIEW`, which is Chat since the chat renders the transcript (chat mode C9). It was Terminal while the chat showed no conversation. Because every settings change writes the whole snapshot, storing the default would pin it, so a browser that never chose follows that change. A tab switched to Terminal before C9 stored nothing, because Terminal was then the default, so it now opens in the chat. It sits below Ripple in Settings → Appearance and travels with the appearance group in Settings Sync only once chosen. A stored or imported value other than the two views counts as no choice.
- **Ripple (experimental)**: a reading overlay with an always-available divider on the existing native agent terminal. Settings → Appearance places Ripple immediately above Reduced animation and motion. The browser-wide `rippleEnabled` setting starts the divider at the bottom with output and input covered when enabled, or at the top for the full CLI when disabled (the default). Changing the switch resets saved divider positions to that default. Users can then drag anywhere from the top (full CLI) to the bottom (full reading view), without a Renderer menu. Row-boundary preferences are browser/host-scoped placement overrides bounded to the latest 256; only the appearance default participates in portable settings sync. Legacy Renderer overrides are no longer read. Shell, login and dashboard terminals remain native. Opening Ripple reserves two rows from the fitted terminal height through the existing resize path, leaving columns unchanged. Returning to full CLI restores those rows. Neither action replaces the xterm instance, PTY attachment, input encoding or clipboard bridge; dragging within the reading view does not repeatedly resize the grid. Translate the native input down by the reserved row height so the reading area gains breathing room while input stays bottom-aligned. A vertical grip at the far-right edge controls the reading/native boundary without a divider line. It retains the original surface/muted colours and snaps to terminal rows and stores the exposed native row count from the bottom; within three rows of a recognised input area, it stores an offset from that input instead, following draft expansion/contraction. Offsets may lie just above or below the input; explicit endpoints remain fixed. Existing nearby numeric preferences upgrade when the input is recognised; distant boundaries stay fixed. Pane/font resizing clamps the visible boundary without overwriting that preference. Arrow keys adjust the focused divider; double-click or Home restores the appearance default. Top and bottom endpoints stay anchored across pane resizes; their grip remains inside the pane. Automatic placement recognises Codex, Claude Code and Gemini CLI prompt markers near the cursor and OpenCode's input-panel border; normal-buffer CLIs can have their composer high in a short screen. With a recognised composer, the unused blank tail is translated out of view to align native input at the bottom, without changing terminal rows or PTY dimensions; moving the divider to the top restores its original position. Automatic Codex placement includes its live Working indicator and tip, identified independently of animated spinner glyphs. If a manual boundary leaves that status in the reader, it retains one literal block across animation frames rather than switching between Markdown paragraphs and lists. Indentation detection uses the original terminal text and ignores Working spinner frames, so their glyphs and style annotations cannot reformat neighbouring code or prose. A neighbouring blank row and the terminal fit remainder leave breathing room without clipping the first exposed native row; manual row placement still wins. Unknown layouts retain the five-row fallback and manual divider. OpenCode's input border also bounds its conversation columns so its sidebar is not mixed into the reader; its painted canvas supplies reading colours without changing application controls. The reading overlay has no heading, toolbar or floating latest-output button; moving the divider to the top exposes the full native screen when needed.
  **Covered input.** The overlay covers the native grid from its left edge; only the right side reserves the handle gutter, so native cells cannot show through beside projected controls. A manually raised split keeps its exposed native composer and existing reading behavior. When the divider covers the live terminal caret, including at the enabled default, Ripple renders the covered control rows as literal monospace cells with a projected caret, outside Markdown/rich parsing. Draft punctuation, wide/combining characters, ANSI styles and concealed cells retain their native meaning. Clicking a current cell reuses the same validated source anchor and negotiated xterm mouse encoder; CLIs without mouse reporting simply receive focus at their existing caret. Browser drag-selection does not send a click. The original xterm textarea remains in place and owns keyboard encoding, paste, shortcuts, composition and mobile input. Only its coordinates follow the projected caret while covered, so IME candidates and mobile keyboard focus track the displayed input. Composition text is mirrored without resending it. Cursor-only updates refresh the projection; native cursor hiding is respected. Returning to the default/native split, hiding the viewer or unmounting removes the coordinate override without replacing the textarea, PTY or draft. `test/dev/ripple-input.mjs` covers desktop/mobile input and restoration, and the opt-in `ripple-input-live.mjs` verifies real Codex editing and resizing.
  The reader uses the pane's full width, proportional prose, monospace aligned output/code, and browser selection/copy. Surviving Markdown and CLI-hard-wrapped prose reflow; generated style markers preserve parsed ANSI foreground/background colours, bold, italic, underline, strike, dim and inverse styling through the shared Markdown renderer. Concealed cells remain concealed. Recognised Codex, Claude Code and Gemini prompt markers and OpenCode’s coloured user panels become right-aligned user bubbles. Indented continuation lines, Markdown lists, code and intervening blank paragraphs stay inside the same prompt bubble; unindented output starts a new block. A Codex prompt on the actual first viewport row is a pinned one-line summary, with or without an ellipsis: its bubble excludes following indented output and keeps the native jump-to-prompt click. Prompt bubbles use the shared themed hover surface, stripping CLI backings while preserving inline text colours and emphasis. Outside prompts, stale neutral CLI backgrounds with less than 4.5:1 contrast against the terminal’s default foreground are omitted; explicit foreground/background pairs, inverse styling and coloured highlights are retained. Terminal padding and Gemini’s half-block backing edges are omitted. These rules are best-effort screen presentation, not a conversation transcript or role protocol.
  Read only the current terminal viewport above the boundary, bounded to 600 rows and 32 Ki characters, with shared rich-output detection limited to 32 blocks and the same conversation-column clipping, excluding sidebars. Gemini's recognised alternate-screen scrollbar gutter is omitted. Box/block drawings retain monospace cells with connected line spacing. Numbered diff rows retain literal line breaks. The reader has no independent vertical scroll range and is always top-aligned. Typography, spacing and scale remain fixed while scrolling; the two reserved terminal rows provide extra room. If content exceeds the reading area, omit older complete output blocks first so the newest covered block remains visible; keep the pinned prompt and original source anchors, and restore omitted blocks when space becomes available. Reuse the parsed blocks rather than re-parsing truncated Markdown, with bounded layout measurements. If the pinned prompt and newest block alone exceed the available space, clip the excess instead of changing styling or introducing a second scroller. Do not omit the first wrapped viewport continuation. Prompt bubbles remain within the reading width. Horizontal code and rich-output overflow stays scrollable without visible scrollbars. Every vertical wheel gesture relays immediately through xterm's negotiated mouse/scroll handling. Forward standard wheel deltas without synthetic legacy wheelDelta values, whose Chromium sign convention otherwise reverses normal scrollback. Printable input and editing keys from an unselected reader focus and reuse the native terminal; selected browser text retains copy behavior. Editing-key forwarding preserves key codes and modifiers, including Shift+Arrow. Updates are throttled to 32 ms while visible and hold during browser selection; native scrolling and delayed CLI redraws update the same projection. Buffer switches replace the projection rather than accumulate stale frames. Parked/hidden readers and the full-CLI top endpoint suspend reading-view work; the top endpoint watches size changes only.
  Mobile uses this same overlay in the existing phone terminal, with the same appearance switch in mobile Settings. Coarse-pointer dividers have a 44-pixel touch target and retain both endpoints across viewport/keyboard resizing. Vertical swipes relay immediately through xterm’s existing wheel encoding, sharing the desktop reader’s fixed, top-aligned presentation without a second scrolling layer. Horizontal code scrolling, pinch gestures and browser text selection remain native. Phone composer and terminal keys stay available below the reader, including at the full-reading endpoint. The mobile browser check exercises the mounted phone terminal, rich output, touch dragging, native history relay, input keys and resized/reloaded boundaries.
  Cell styling also retains overlines, all five supported underline variants and underline colours, painted whitespace, bright-on-bold palette selection, and OSC 8 HTTP(S) hyperlink labels/targets. The read-only `ripple/xterm-style.ts` bridge accesses the pinned xterm 6 extended cell attributes and live colour/link services; absent internals fall back to public cell styles. OSC 4/10/11 palette/default changes and 104/110/111 resets refresh existing projected cells. Unsupported xterm effects (such as text blinking) are not invented by Ripple. Browser checks feed actual VT sequences through the mounted terminal to verify this bridge.
  Markdown shares the editor's parser/extensions with raw HTML escaped, images disabled and links restricted to HTTP(S); rendered HTML is sanitised. Ripple strips its private presentation markers before normalising Markdown link destinations. Plain URLs and file paths reuse the native terminal's bounded, wrap-aware buffer detectors; ambiguous file candidates retain their resolve-validated shorter alternatives. The native URL opener owns browser/desktop dispatch and SSH localhost rewriting for both views. File hover/activation shares the native resolution cache/target conversion and workspace open callback, including outside roots, directories and line/column positions; Command/Ctrl-click or keyboard activation opens a resolved path, while ordinary clicks retain selection. Candidate budgets remain separate for paths and URLs. Rendered text retains bounded source offsets into the shared native per-character cell map, including wide and combining glyphs. Browser glyph hit-testing maps a click through proportional wrapping and Markdown emphasis to its original terminal cell; xterm encodes the mouse press/release with the original modifiers. This is generic text anchoring, with no Codex disclosure-label rules. Link opening takes precedence, selection drags remain browser actions, and mismatched width, viewport, buffer or row text suppress stale clicks. Generated rich-output text is not mapped to terminal cells; moving the divider to the top retains full native interaction for those areas and non-mouse layouts. Pinned prompt summaries also accept Enter/Space. Browser checks cover destination integrity, file opening, generic glyph coordinates and stale-click rejection; isolated Codex 0.166.0 sessions verified a collapsed-output click opening the real detail view and a pinned-summary click restoring its original multiline prompt. Mermaid/LaTeX source uses the existing detector, themed renderer, serial queue and security settings at natural reading size. Inline maths defaults to preview and has a dotted underline: clicking the expression or pressing Enter/Space while focused switches between typeset maths and selectable TeX source, using the same interaction as the native terminal. It has no overlaid icon; display maths and diagrams remain previews in Ripple. Already-rendered terminal diagrams/formulas remain glyphs; Ripple cannot recover source, collapsed content or history the CLI has not drawn. Codex's explicit copy response can contain original Markdown via OSC 52; that is not a continuous source feed and Ripple never initiates clipboard requests. The opt-in `node packages/web/test/dev/ripple-live.mjs` check launches a direct isolated Codex PTY against the UI preview, never puddled, and verifies real scrolling, styles, native editing, boundary dragging and resizing. `RIPPLE_CODEX_CWD` resumes a previous test directory without another model turn. Provider-shaped browser fixtures cover all four adapters. Additional live verification used Gemini 0.67.0 with its built-in fake-response mode and OpenCode 1.19.5 with an imported synthetic conversation, each in temporary configuration/data directories, including native history scrolling and return-to-latest with an unsent draft preserved; Claude 2.1.318 showed its submitted prompt and native input, but successful model-response verification was unavailable because its login had expired.
- **Session menus**: group Rename, Resume/Kill and Archive/Unarchive first; Runtime (without ellipsis) and Clear captured env second; account moves, handoffs and worktree/editor actions third. The shared dropdown and context-menu presentation use the same ordering and action policy.
- **Inline diagrams and maths**: complete blocks in terminal output render Mermaid and LaTeX directly over its source cells, using the Markdown preview's token-themed Mermaid renderer and KaTeX (`trust: false`, DOMPurify). Recognise complete `mermaid` fences, unfenced `flowchart`/`graph` and `sequenceDiagram` declarations (agent renderers often strip fences), inline `$…$`/`\(…\)`, display `$$…$$`/`\[…\]`, and `math`/`latex`/`tex` fences. Ordinary code fences, code spans, escaped dollars and currency remain literal. Inline expressions crossing physical rows remain literal when their rectangle would obscure surrounding prose. Terminal diagrams use compact layout spacing to retain legible labels. Each rendered block fits within its original rows without changing PTY bytes, grid size, scrollback or input. Inline maths uses the shared underlined direct preview/source toggle described above, with no overlaid button. Its source mode exposes selectable TeX text within the same cell rectangle; toggle gestures do not reach the CLI. Display maths and diagrams retain the hover source button exposing the original cells; coarse pointers keep that button visible. Local selection and find selections reveal the source automatically. Incomplete or invalid expressions stay readable as source. Renderers load only when matching content exists, reuse Markdown's serialised Mermaid queue and security policy, and refresh on theme changes. Detection batches active-buffer scans at 120 ms during output, including replay, with at most 128 context rows on either side of the viewport, 32 Ki characters and 32 visible blocks. Scroll/resize/buffer switches rebuild the projection; output immediately hides stale overlays while waiting for the new buffer, while source signatures retain unchanged diagrams through unrelated TUI updates. Hidden or parked terminals perform no rich rendering. No source recovery is attempted when an agent has already converted a formula or diagram into other terminal glyphs.
- **URLs**: a custom xterm.js link provider for plain-text HTTP(S) URLs, plus a custom `linkHandler` for OSC 8 hyperlinks (how Claude Code prints its URLs) — both open through the same path; without the handler xterm's built-in OSC 8 fallback showed a native confirm() and then opened a blank window whose location it assigned, which the desktop shell's window-open filter denies, so accepting the dialogue opened nothing (fixed 2026-08-05). URL and file-path providers share the bounded per-character buffer-cell mapping, so soft wraps, indented TUI hard wraps and resize reflow retain the complete target from every visual row. URL hard-wrap inference requires an unfinished URL at the right gutter (up to eight cells) or a slash followed by a path-shaped continuation; blank lines, new URLs and prose boundaries stop the join. Balanced URL parentheses, IPv6 brackets, query escapes and fragments are preserved; enclosing prose punctuation is excluded. Plain click (or cmd+click—match both) opens in a new browser tab. In SSH mode, URLs pointing at `localhost:<port>` on the host are rewritten to the tier-2 proxy path so they work from the client; in local mode they are left untouched. The SSH-mode signal is the `?host=` boot param the CLI sends at connect time; a local `puddle launch` boot clears any host stored by an earlier SSH launch on the same origin, so the mode can never go stale.
- **File paths**: a custom xterm.js link provider (`registerLinkProvider`) matching `path(:line(:col)?)?` patterns. A token is path-shaped when it has a prefix (`/`, `~/`, `./`, `../`), contains a `/` (a multi-segment relative path like `.worktrees/hil-demos`), or is a bare filename with an extension (`src/foo.ts:12:3`) — so extensionless directories and files light up too, while plain prose and decimals stay quiet. A leading `@` (Claude Code's file-ref syntax, `@~/notes.md`) is stripped. Paths remain one link across soft wraps and TUI line breaks, including repeated continuation indentation, a right gutter of up to eight cells, and deliberate breaks before or after a directory separator. Directory components containing spaces and paths enclosed in quotes, parentheses or brackets retain their full spans; ordinary tokens and standalone absolute paths remain resolve-validated fallbacks. Matching retains a per-character buffer-cell map, so wide glyphs, combining characters and terminal resizing cannot shift the clickable range. Scan at most 32 rows in either direction and 2,048 characters per candidate window; validate joined paths before activation and retain individual-line alternatives when neighbouring text is unrelated. On hover, validate via `GET /resolve` before underlining (the real filter — a false positive just never underlines); on cmd/ctrl+click, open the target. The command palette's **Open path** action accepts the same host paths directly, resolving relative input from the Files sidebar's bound worktree or project-directory fallback. Both entry points share the resolver, while directory opening reflects their intent: a terminal link to a directory enters a pinned browse there; **Open path to a directory already inside the bound worktree/directory target keeps that tree, surfaces Files, expands every ancestor and the directory itself, selects it, and leaves the current pin unchanged**. **The whole daemon host resolves, not just the worktree** (15.2): relative paths resolve against the worktree/directory target, `~` against the daemon host's home, and absolute paths as themselves — only a path that names nothing 404s (the pre-15.2 escape-collapses-to-404 rule is retired; the browse machinery already serves any absolute root, 12.3/12.4, so confirming existence added no capability). Target containment decides the SHAPE of the answer: a file inside opens the ordinary worktree tab (or a rooted `external` tab for the project-directory fallback); a file outside returns `root` + relative `path`, opens an **`external` tab** (§8), and makes its containing directory the shared Files / Search / Changes location; a directory returns `kind: 'dir'` with its absolute path and, when contained, its optional root-relative `relative_path` (16.1). A directory outside the target — or any terminal-linked directory — **binds the file tree to it as a pinned browse**: the same state the `..` walk enters, so unpinning leaves the browse and **Back to the worktree releases the directory pin as it returns**. Every directory path surfaces Files (uncollapsed, or the overlay on a phone) so the result is visible. Containment is checked against the raw target root and its realpath (macOS tmpdir symlinks make agents print either spelling); a symlink inside the target still reads as inside, as the explorer treats it.
- **Image paste**: pasting an image into a terminal (an `image/*` clipboard item with no text alternative — screenshots, copied images) uploads the bytes via `POST /api/worktrees/:sid/paste` into the session worktree's `.puddle/pastes/` (git-excluded like the rest of `.puddle/` — §4) and inserts the returned worktree-relative path into the terminal's stdin, unsubmitted, for the agent to read. This is what makes image paste work in SSH mode: the agent's own clipboard read (e.g. Claude Code's Ctrl+V) happens on the host machine, whose clipboard does not hold the client's image — so the bytes travel over the API instead. Works identically in local mode; mixed clipboards (text + image) keep xterm's normal text-paste path. Capped at 20 MiB; png/jpeg/gif/webp. When the terminal is re-attaching as the upload finishes, the path is not written and the paste fails with "The terminal is reconnecting. Nothing was sent."
- **macOS line editing**: on Mac clients the browser eats ⌘←/⌘→ (history back/forward) before the PTY sees them, while xterm encodes ⌥←/⌥→ as `CSI 1;3D`/`CSI 1;3C`, which stock macOS zsh does not bind and therefore leaks as literal `;3D`/`;3C` text. A custom xterm key handler sends portable Readline/ZLE controls instead — ⌘← → `Ctrl-A` (line start), ⌘→ → `Ctrl-E` (line end), ⌘⌫ → `Ctrl-U` (delete to start), ⌘⌦ → `Ctrl-K` (delete to end), ⌥← → `Meta-B` (previous word), ⌥→ → `Meta-F` (next word) — matching native macOS field behaviour. Applied only on Mac, so Meta/Super and standard Alt-modified cursor sequences are untouched elsewhere.
- **Terminal copy/paste**: **⌘C** on Mac and **Ctrl+Shift+C** elsewhere copy the terminal's local selection, falling back to the most recent stashed OSC 52 payload. **Ctrl+C** also copies a visible local selection, then clears that selection and the stash so the next Ctrl+C interrupts. A selection of only whitespace and line breaks is not visible, and plain Ctrl+C never copies the stash. Otherwise it retains the application's interrupt/copy behaviour. **Highlighting alone never touches the browser clipboard**: unsolicited `OSC 52 ; c ; <base64>` writes are stashed until an explicit copy gesture. Mouse-aware applications can produce their selected text only after receiving a copy key. With no local text, forward the actual chord (CSI-u Super+C or Ctrl+Shift+C; plain Ctrl+C remains ETX), reserve a browser clipboard write during the gesture, and accept one OSC 52 reply within two seconds. Together with the Codex adapter's terminal clipboard setting (§5), this covers normal drag selection over SSH without needing a second copy press. Command+C never becomes an interrupt. Desktop **Edit → Copy** follows the same path through the native copy event. A selection consisting solely of one HTTP(S) Markdown link or autolink copies its destination as plain text, including stashed/delayed OSC 52 replies and touch Copy; surrounding prose and other Markdown remain literal. A locally selected complete wrapped URL is joined only when it matches the buffer link, removing the TUI gutter and line breaks without expanding partial selections. Typing, a new mouse selection, focus loss, replay, detachment and terminal disposal cancel pending copies and clear stashed text; inactive/replaying viewers ignore OSC writes. Clear/malformed payloads invalidate the stash; OSC 52 read requests (`?`) never read or send the client clipboard. Clipboard permission failures are visible and leave the received text available to retry. The bridge handles terminal output only: an application which writes the daemon host's native clipboard without OSC 52 remains outside the browser's reach (see the Claude Code adapter's copy-on-select finding). **⌘V** uses xterm's native paste event (text through its normal path, images through `/paste` above). **Selection under mouse-reporting TUIs**: ordinary drags remain application-owned; **Shift+drag** forces a local selection on non-Mac clients; Mac clients use **⌥+drag** (`macOptionClickForcesSelection`).
- **In-view find**: **⌘F** on Apple clients and **Ctrl+F** elsewhere opens the same compact find widget over every xterm surface (agent, terminal, login, and dashboard shells). The official xterm search addon searches the complete retained scrollback, follows soft-wrapped lines, highlights all matches, selects and scrolls to the active one, and updates as output arrives. Enter / Shift+Enter and the arrow controls move next / previous with wraparound; case, whole-word, and JavaScript-regex toggles match the rendered-file control (§8); Escape closes it and restores terminal focus. On macOS plain Ctrl+F remains a PTY key (readline forward-character) rather than being stolen as a second find binding.
- **OSC 7733 is puddle-internal**: session shells report captured-env changes over this side-channel (§4), which the daemon parses and strips at the PTY-output choke point — before recording and broadcast — so the web terminal, `puddle attach`, replay, and the on-disk logs never see it.
- **Open in editor**: a session's menu offers "Open in VS Code" / "Open in Cursor", each a deep link opened via `window.location.href` (not `window.open`, which would pop an unwanted blank tab for a custom scheme handler). Local mode: `vscode://file<worktree_path>` / `cursor://file<worktree_path>` (the worktree path is absolute, so plain concatenation already yields the correct single slash; each path segment is percent-encoded with `encodeURIComponent` so spaces/`#`/`?`/`%` in filenames can't corrupt the URI, while the `/` separators stay literal). SSH mode: `<scheme>://vscode-remote/ssh-remote+<host><worktree_path>` — the host is minimally escaped (only `%#?` and space) so `user@host:port` keeps its literal `@`/`:` for the remote-authority parser; VS Code and Cursor share the same remote-authority scheme since Cursor is a VS Code fork. Host precedence: the client setting (Settings → Editor → "SSH host for editor links") beats a captured `?host=` boot param (stored in `localStorage`, stripped from the address bar) beats local mode. The CLI sends `?host=` at connect time; for a manual `ssh -L` tunnel it never covers, the client setting is how a host gets configured.

## 8. Editor, diff, and git history

**Embedded preview drag shield.** While a strip drag is active, every pane body carries a transparent interaction shield so an HTML iframe cannot swallow the pointer and make that pane unreachable. Generated LaTeX PDF tabs remain ordinary persistent external tabs: they move, reorder, and edge-split into any pane through the same layout reducer as every other file tab.

**Control trays.** Related controls share `ControlTray`, common geometry and theme-token fills. Navigator mode trays use `--bg-elevated` and the host accent for the selected mode (gold when unset). Action-only groups have hover feedback without a selected mode: header/notebook actions remain unfilled, while expanded new-session controls have the navigator tray fill. Collapsed control trays and project/session groups use `--bg-tray`, with a brighter navy step in dark mode. Filled trays have the shared island outline and surface radius; floating PDF zoom controls retain their overlay backing. Collapsed sidebar toggles sit above a horizontal separator inside their trays, aligned with the pane islands. The archive target is a separate full-rail-width island at the bottom.

**Shared geometry and file presentation.** The shared Files/Search/Changes target heading shows the folder basename in bold at the file-tree row font size. Long names scroll from the left, resetting on location changes; the tooltip sits immediately to the right and shows the absolute path. Row height, tab-strip height, control height, corner radius, list inset and icon gap live in `--ui-*` tokens, with compact density overrides. Search and Changes reuse explorer file-type icons; Git badges remain independent. Search, Changes, Worktrees and expanded session rows use the same rounded list insets, while multi-line session rows can grow vertically. Collapsed session marks are 20px normally and 16px in compact density, before UI scaling.

**Header boundary.** The header is one inset, rounded, outlined island using the shared surface tokens. Identity and workspace actions share the background with a full-width clickable command area, separated by short centred vertical lines. The command label and shortcut remain centred relative to the screen; hover fills the available central section. There is no horizontal divider below the header, and its workspace gap matches other islands. Native desktop title-bar height and traffic-light placement are preserved.

**Floating workspace.** Pane frames, expanded sidebars, filled trays, dashboard tiles, the home terminal, dialogs and popouts use a one-pixel inset outline from `--border` without changing layout dimensions. Overlays retain their shadows. The Settings navigation retains its vertical divider. Surfaces share `--ui-surface-radius` and gaps share `--ui-surface-gap`; shell ground is `--bg-base`, while pane frames and tab strips use `--bg-surface`. Active tabs and editor interiors use `--bg-base` (white in light mode). Collapsed sidebars contain floating icon groups rather than full-height panels. Expanded repository/project groups have no individual fill or outline and are separated by horizontal dividers. History and Archive are separate sibling islands, with transparent resizing gaps; History fills the remaining height and Archive stays anchored to the bottom. Workspace split handles remain operable without visible lines.

**Editor surfaces.** Pane content has its own stacking context so single-tab pane controls stay above floating editor trays. Each editor pane has a small side/bottom inset and rounded corners using the shared radius token. Source editors, diffs, notebooks and document previews share the clipped surface beneath the floating tabs, with a further 4px interior inset so line highlights do not meet the outer background. Terminal bodies retain the outer inset framing and their existing resize observation. Ordinary source editors reserve one line-number digit initially, grow automatically with the model's line count, add a small left inset and reserve 5px for decorations plus Monaco's folding controls.

**Per-file editor settings.** Each text-file tab offers a compact Editor settings menu for tab size (1–8), word wrap and a searchable syntax-highlighting language from the bundled Monaco catalogue, including plain text. Tab size and wrapping inherit client defaults until explicitly overridden; syntax defaults to extension detection. Overrides are bounded to 500 file identities in the current browser window and survive pane/tab remounts, but not reloads. Scope includes the transport host, session, browse root and path; untitled drafts include their profile, and commit views include their revision. File and working-tree diff views share overrides. Settings do not edit file contents or change compilation providers. Notebook tab indentation/wrapping also apply to cells; its syntax setting applies to JSON source, with cell languages unchanged. The wrap shortcut in a file tab updates that file’s override. Non-file surfaces retain their client-wide shortcut.

**Pane tabs.** Active tabs float inside the strip with rounded corners on all sides and space above and below. Tabs are separated by space, with no divider lines. Hover controls preserve the rounded shape. Dragging blank tab-strip space moves the entire pane with its tabs, active tab and preview state intact: centre drops swap panes, edge drops place the pane beside the target. Self-drops, drops outside the grid and Escape cancellation leave the layout unchanged. Individual tabs retain their existing drag behaviour.

**Session tab controls.** Hovering an agent or terminal tab reveals Stop before Close while the session is starting, running or waiting for input; exited or interrupted sessions instead show Resume, Archive and Close. The controls use the same overlay and styling as a file tab's preview control, and coarse-pointer devices keep them visible. Resume is disabled when the worktree or native conversation is missing. Stop, resume and archive use the existing session mutations without confirmation, disable lifecycle actions while pending and report failures; resume follows an existing live conversation when the daemon identifies its placement. Archive closes the session's tabs only after success, including when a session update has already unmounted the archive button. Empty split panes collapse through the normal tab-close behaviour; closing a tab alone retains the session.

Notebook execution observation (26.3) accepts an optional known run id/revision,
or null for a previously empty run. An exact match returns only `unchanged: true`
without encoding cell sources or outputs. Omission and changed observations
return the full existing snapshot. Older clients retain full responses; newer
clients only opt in on supporting hosts. First observation, reconnect,
invalidation and recovery from a failed read obtain full snapshots. Idle and
completed notebooks continue discovery at five seconds; running ones use 250 ms.
Unfocused windows use the shared 12× slowdown and focus restores fresh reads.
Cancellation affects observation only and never submits/replays execution.

**Workspace layout.** Three columns: a **left navigator** whose top is a horizontal icon row — Files · Search · Changes · Worktrees — with the collapse control on the right of that row, over the selected navigator's content. Collapsed, the navigator becomes a slim rail of those same icons stacked vertically; clicking one expands the sidebar straight to that navigator (state persisted in `ui_state`). A **centre** is a free-form **tiling area** — one surface **per project** by default, or one shared across the profile's projects with `projectBasedLayout` off (§11 reload semantics) — where editor tabs (files, diffs, commit diffs, media) and agent terminals share one space: a tab drags along a strip to reorder (a caret marks the insertion point), onto a pane's body to move into it, or onto a pane's edge to split it (top/bottom/left/right) into an arbitrary recursive grid of resizable panes (VSCode editor-groups style). A STRIP drag (the tab chip itself) always **moves** — file tabs exactly like terminals, leaving nothing behind in the source pane; another pane's tab of the same file is an independent tab and stays put (the move takes the key from the source leaf only) — while a SIDEBAR drag **opens** (decision 2026-08-06, `DropSpec.copy`): the file tree names content, not a pane, so dropping a file already open elsewhere grows a second tab of it (both share one refcounted buffer) instead of yanking the first out of its pane — which is also what makes the same-file split possible (edge-drop a pane's only file onto its own edge; move semantics collapsed that to a no-op). Within ONE pane a tab stays unique — a copy-drop into a pane already holding the file focuses it — and a session tab is one live PTY, so it always moves whatever the gesture. Every drop **pins**: a preview tab deliberately placed stops being ephemeral. The sidebars feed the same engine: a file row from the tree or a session from the right sidebar (row or collapsed rail glyph) drags onto a pane and drops through the identical zone geometry — centre inserts, an edge splits — opening a PERMANENT tab, so one gesture opens and positions at once (a dropped session also claims the URL). These sidebar drags ride native HTML5 DnD (the tree and the session list already are native draggables, for internal moves and reordering) with a zod-validated `application/x-puddle-tab` payload; pane-to-pane tab drags keep their dnd-kit path. Terminal portal containers stay stable and their DOM is adopted into whichever pane shows them, so an immediate move never rebuilds the viewer or drops a PTY; open editors share one refcounted model per file. **Preview tabs** (VSCode-style): single-clicking a file, session, or terminal opens it in one reusable _preview_ slot per pane (rendered in italics) that the next single-click replaces once the pane has multiple tabs; a lone tab is retained when a second item opens; double-clicking the item — or its preview tab — pins it permanently. A slot showing a **rendered** view stays rendered (decision 2026-08-05): the file replacing it inherits `view: 'preview'` when it too has a rendered view, so a directory of markdown can be skimmed by single-clicking down it instead of toggling every arrival one tab at a time. A view the caller names explicitly (the ⌘-clicked link out of a preview) wins, and a file with no rendered view inherits nothing. **Every list that opens content behaves this way** (decision 2026-08-03), not just the files tree: an uncommitted change, a file inside a commit, and a search hit all peek on a single click and pin on a double, so scanning a result list leaves one tab behind rather than a strip of them. A preview **terminal** is never silently discarded (it is a live PTY): opening something else pins it and opens the new tab alongside, so an agent you were watching can't vanish under a click. The tree persists in `ui_state.layout_tree` (a leaf's `previewKey` names its ephemeral tab; legacy snapshots migrate to an equivalent editor-over-terminal split). **Double-clicking a strip's blank tail** — or the `tab.newUntitled` hotkey (⌃⌥N; plain ⌘N on desktop), which targets the focused pane — opens a fresh **untitled draft** in that pane (10.3) — deliberately **worktree-agnostic**: the content lives in the profile's own store (`profiles/<id>/untitled/untitled-<n>.md`, `POST/GET/PUT/DELETE /api/profiles/:id/untitled[/:name]`), persisted continuously (debounced) while edited, so it survives reloads and follows the profile across machines. Its tab (`kind 'untitled'`, `session` = the nil uuid — it binds to no worktree, and the sidebar falls back to the URL session while it is focused) rides the ordinary tiling machinery. **⌘S opens a save-as dialogue** targeting the sidebar-bound worktree: pick a worktree-relative path (never overwrites an existing file), the draft is written there, deleted from the profile store, and the tab swaps to an ordinary file tab. **Closing** an untitled tab asks first, then discards the draft — nothing lists orphans, so the tab is the draft's only handle. And a **right sidebar** lists the project's sessions — "session" is the umbrella over both kinds, agent and terminal (§4); the creation affordances say **"New agent"** (robot icon) and **"New terminal"**, in the sidebar header and the ⌘K palette alike; the header's symbols read **Agent · Terminal** — each creates a session (the Scratchpad is a top-bar popover, §11, no longer a sidebar view; the old `ui_state.right_panel` key remains in the schema for wire tolerance but nothing reads it) (header mirrors the left navigator: the collapse control on the left edge, the Agent · Terminal controls on the right; collapsible to a slim rail that keeps the reopen, new-agent, and new-terminal buttons, then — below a divider — one clickable session glyph per live session so you can switch sessions without reopening the sidebar, the active session's glyph carrying the same `bg-elevated` fill-shift that marks the active session when expanded — no border). In the expanded list the active/hover row bleeds its fill to both sidebar edges, and each row's actions menu (⋯) reserves no width until the row is hovered (so the title/branch/badges use the full width). The same lifecycle menu (resume/kill/rename/archive/unarchive/move/open-in-editor/open-terminal-in-worktree/spawn-agent-in-worktree — the last two spawn a session that joins the session's worktree directory: a plain shell, or an agent on a chosen account picked from a submenu whose first entry is the profile's default account, so opening it and pressing Enter spawns the default, §4) also opens on **right-click** of a session wherever it appears — the expanded row, the collapsed rail glyph, or its tab in the top strip. Archived sessions are not shown inline; they collapse under an **Archived** disclosure at the bottom of the list, where each still carries the ⋯ menu to **unarchive** it (§4). Open, the pane **groups by project** exactly as the live list does (same project order, a dimmer inert header — finding a session again is the job, not navigating), each row trading its account line for **when it was last active**, and its top border **drags** to give the pane more or less of the sidebar (decision 2026-08-04; the height is per-browser in `localStorage`, capped against the sidebar so it can never swallow the live list — `components/resizable-height.tsx`, which the Changes navigator's uncommitted/History border uses too). **Archive-by-drag** (decision 2026-08-03): a session dragged onto the Archived header — or, collapsed, onto the **archive icon at the rail's foot** (which a click expands) — is archived on drop, no confirmation (nothing is destroyed, §4). Both payload paths land there: the sidebar's own rows and rail dots (native `application/x-puddle-tab` drags) and the centre strip's terminal tab chips (dnd-kit — the tiling DnD context wraps the whole workspace so its drags can leave the panes); editor tabs are ignored. While a session drag is live the Archived header shows even with nothing archived yet, so there is always somewhere to drop. By default the sidebar shows **every project's sessions**, grouped by project — a clickable project-name header when expanded, a divider plus a five-character project label on the collapsed rail — the project order inheriting the homescreen's `profileSettings.projectOrder` (§11); a click navigates into that session's own project. **Two INDEPENDENT per-browser client settings** decide the scope (Settings → Appearance; they were one setting through v0.0.24, which forced an editor layout choice on anyone who only wanted a focused session list — decision 2026-08-03, and `client-settings.ts` reconciles a stored snapshot of either vintage in both directions so neither behaviour flips under an upgrade). `showAllProjectSessions` (default ON) is this list: off, it lists only the current project's sessions, keeping every project name as a navigation target either way, and the Archived disclosure follows it — every project's archived sessions in sidebar project order when on, only this project's when off — **except under a project-based layout, which always keeps the disclosure to its own project** (decision 2026-08-05: that mode's whole premise is a window about one project, so another project's archived session offers nothing to do here). Within a project the disclosure is ordered **newest conversation first**, by the same last-activity timestamp its rows show (falling back to creation), and takes no saved drag order — nothing is dragged into it, and "what was I last doing" is the only question it answers. `projectBasedLayout` (default ON since 2026-08-04) is the CENTRE: on, the tiling area persists **per profile and project** instead of one shared surface (§11 reload semantics) — returning to a project brings its own panes back, which is what a project-shaped workspace implies; off, one surface follows you between projects. Either combination is expressible, including a per-project layout beside a cross-project session list. The session list scrolls **without a visible scrollbar** while the controls stay fixed, so a long list still works; a collapsed glyph's tooltip shows the session name over its branch. The list is **drag-reorderable** in both views — within a project's group in the cross-project view (a session never changes project by drag), and in the collapsed rail just like the expanded rows — persisted per-profile in `ui_state.session_order`; a newly created session appears at the top of its group until dragged (the ordering keys on session id, so it applies uniformly to every session type). Changes and Search are _navigators_, not full views: each is a list, and selecting an entry opens its content as a centre-editor tab, so the editor is the single content surface. The pin binds the **whole sidebar** to one worktree — Files, Changes, and Search all follow it; unpinned, the sidebar follows the **focused pane's active tab**: every tab carries the worktree it was opened from (a file/diff tab its `session`, a terminal its own session), so clicking into an editor or a terminal body — like clicking its strip chip — re-binds the file tree, search, and git views to that tab's worktree (a terminal click also claims the URL), with the URL-bound session as the fallback for an empty pane. **When nothing qualifies the sidebar binds to the PROJECT'S OWN repository directory** (decision 2026-08-03): a project whose sessions are all archived, one with none created yet, or simply none in focus used to leave Files, Changes, Search, and History empty — four blank panels while a project was open, which is always. The fallback is a **directory target** (protocol 12.4): the nil session id plus `?root=`, so every navigator keeps the props it already takes for a worktree and the daemon resolves the directory from the root (§6 API). It is a full binding, not a preview — the tree mutates, files open and SAVE (as `external` tabs, the kind whose identity and requests carry a root), Changes shows the directory's own uncommitted work, History its commits, Search greps it, and ⌘S places a draft in it. Two things are genuinely session-shaped and stay absent: the **pin** (there is no session id to pin — it is the fallback, so nothing can pull the binding away) and **Open Terminal in Directory** (the daemon confines a terminal's `cwd` to a worktree, 11.1). On a daemon older than 12.4 the empty state stands, since it would answer git questions about the wrong repository. The header under the icon row names the one **absolute current file-tree location** shared by Files, Search, and Changes (with the daemon home ~-compressed so the identifying tail gets the width), and carries the pin toggle (a solid glyph when pinned; left of the worktree dropdown) plus the dropdown to bind another. **Parent-directory browsing** (10.2, editable 10.4): a `..` row under the Files header walks ABOVE the worktree into a browse tree (`?root=` on the file routes) — expand directories, keep walking up, open files as **`external`** tabs (`editorTabRefSchema.kind 'external'` + its absolute `root`; media renders through the same viewer, and markdown/HTML get the same source ⇄ rendered-view toggle — the preview pipeline keys its buffer and routes its media/asset fetches by the same `(session, path, root)` the source editor uses, and a ⌘-clicked link inside a rooted preview opens its target against the same root, decision 2026-08-06). External tabs are **full editors**: the shared buffer store, IndexedDB drafts, cross-window peer sync, the model refcount, and the conflict-safe save (409 `stale_file` → reload/overwrite) all key by `(session, path, root)` — the root is part of the buffer identity, or a rooted file and a worktree file sharing a relative path would silently share one buffer — and the save PUTs with the same `root` its GET read. The browse tree **is** the worktree tree (12.3, decision 2026-08-03): it mounts the same `ExplorerProvider`/`FileExplorer` with a browse root instead of a worktree, so every right-click affordance works above the worktree too — New File/Folder, Rename, Delete, cut/copy/paste, drag-move, drag-in upload, Download — because the fs mutation and upload routes take the same `?root=`. Root-qualified Git-status queries keep decorations honest there; the one genuinely worktree-shaped action that stays absent is **Open Terminal in Directory** (the daemon confines a terminal's `cwd` to the worktree, 11.1). On a daemon between 10.2 and 12.3 — which serves the browse tree but would resolve a mutation against the WORKTREE — the tree goes **read-only** (menus keep only Copy Path and Download) rather than silently touching the wrong files. The shared location header renders inside the browse tree's provider, so its Refresh · Collapse Folders utilities drive that tree too. Entering the browse **pins the sidebar** so follow-the-active-session cannot yank the tree away mid-browse; the browse state itself is ephemeral (a reload lands back on the worktree). While browsing outside a worktree, the shared navigator header becomes that browse root; a compact row below offers `..` to walk up and a return button to leave the browse. A file dragged out of it into the tiling area opens as an `external` tab carrying the browse root, not a worktree `file` tab.

**Session tab view** (28.46, chat mode C6). A session tab ref may carry `view: 'chat' | 'terminal'`. It rides `ui_state`, desktop snapshots, drags and window transfers unchanged and is not part of tab identity (`term:<session>` keys ignore it, as do saved-layout signatures). Choosing the default view removes the field, so an absent view follows the client default. A peer older than 28.46 strips the field on write, and the tab then reopens in the default view. A native clear, resume or fork opens the new placement's tab with the source tab's view, including when the target lives in another project's layout. When the source session is open in several panes, the focused pane's tab gives the view.

**Chat or terminal** (chat mode C7). The chat is offered only for interactive Claude Code agent sessions on a host at 28.46 or later, where the tab's `view` survives a write. Headless Claude Code gets a read-only chat. Shells, huddles, other agents, a session the client does not know and a host whose version is still loading show the terminal, whatever the tab stores, and keep the stored value for later. An absent `view` follows the per-browser setting `agentSessionView` (Settings → Appearance, "Claude Code sessions open in", carried by Settings Sync with the appearance group). Its default is Chat (C9). It was Terminal until the chat rendered the transcript. One switch moves between the two: a toggle with two compact positions, Chat and Terminal, each an icon named by its label and tooltip, whose selection slides through the shared tray marker and changes in place under reduced motion. In a tab strip it sits in the chip after the title and stays visible without a hover. Such a chip has a 10.25rem floor instead of 7.2rem, and its hover tray (stop or resume, archive, close) opens just left of the toggle, so the tray stays inside the chip and never covers the toggle, the glyph or a neighbouring tab. The chip's title takes its spare width, so the toggle always ends the chip where the tray expects it (K20): with a short title the tray had opened over the toggle, and a click aimed at Terminal stopped the session. A tab that offers the chat keeps its chip even alone in its pane, so the toggle never depends on a hover and never sits over the chat's header or the terminal (K20, `workspace/panes/lone-edge.ts`). Before, such a pane showed its tab as the thin top edge with the toggle in that edge's hover tray, which only crossing the pane's top edge revealed, so a click at the toggle reached the terminal's screen or the chat's Effort control. A pane holding any other single tab still has no chip. A lone chip may shrink below the 10.25rem floor: its title truncates first, then its glyph and hover tray leave the strip at its start, and the toggle stays in view down to the narrowest pane (64 px). Its stop, archive and close actions stay in the tab's context menu as Kill or Resume, Archive and Close tab (K20 review). Every session tab's context menu offers Close tab, except a huddle's, whose close reviews its drafts and stays in its tray. The `tab.toggleView` hotkey (⌃⌥C, also from inside the terminal, and taken only while the focused tab has a chat, so elsewhere the key reaches the shell, editor or field that holds focus) and a palette entry named for where it goes (Show chat or Show terminal, offered only when the focused tab has a chat) do the same for the focused pane. Switching a background tab activates it first. There is no second toggle inside the chat and no floating chat action over the terminal. Focus follows a deliberate switch: into the terminal, or onto the chat column. While a pane shows the chat it never adopts the terminal's container, so the terminal stays warm in the hidden parking area, attached as an observer and accepting input, and comes back unchanged. The chat column (`features/chat/ChatPane.tsx`, with its reading surface in `chat/ChatReader.tsx`) is a centred column of at most 46rem on the pane's own background with no box of its own. It shows the conversation read-only (C9, below). Human input inside it counts as watching that session for notification focus. The local phone layout offers the chat too (C20, below).

**Chat on a phone** (chat mode C20). The local frontend's narrow layout (`mobile/LocalPhonePane.tsx`) shows the selected session's chat or its terminal, where a desktop tab would offer the chat. The same Chat and Terminal toggle sits beside the session picker at a 44-pixel touch size. The picker keeps at least 12rem, so the session's name stays readable, and the toggle and Review wrap to a second row before it shrinks further. In the narrow layout the `tab.toggleView` hotkey and the palette entry act on the phone's session, never on the desktop tab hidden behind it, and only where that session's chat is offered, so elsewhere the chord reaches the terminal. The phone has no tab of its own, so its choice is kept per session in this browser tab's session storage (`puddle.phone.view:<session>`, `mobile/phone-chat.ts`). Without a choice the phone shows what the session's desktop tab stores, the focused pane's first, and then the `agentSessionView` default, and choosing that same view removes the stored choice. While the chat shows, the terminal is never adopted into the phone view. The workspace keeps it warm (`KeepAliveHost`'s `alsoWarm`), so it stays attached as an observer with its input registered and claims its size with one resize when the terminal is shown. The chat brings its own composer, so the phone composer and its terminal keys show only in terminal view. The phone's reconnecting line is left out only under a chat with a composer, which says it itself. A read-only chat keeps it. Both composers share one draft per session, so a draft survives crossing the breakpoint either way. The phone chat keeps its own reading position. For an interactive Claude Code session the phone composer now sends a prompt as one whole message, as the chat does (`sendTerminalMessage`): text with a line break is refused, with nothing written and the draft kept, while the terminal has bracketed paste off. Shells and other agents keep plain input. The remote app shows terminals only, since remote devices cannot read transcripts before C33.

**Chat store and turns** (chat mode C8). `features/chat/state/chat-store.ts` holds one session's transcript as a contiguous window of entries, oldest first, read from `GET /api/sessions/:id/transcript` in pages of 100. One store serves every pane showing that session (`chat/queries.ts`). It loads the newest page and pulls `after=<newer>` on each hint, and follows a page that does not reach the end with at most eight further pulls. A stale cursor (409), a cursor from another conversation (400 `transcript_cursor_invalid`), `rebranch` and a page from another agent session ref reload the newest page. Nothing else replaces what is shown, and entries never change order: pages add at the ends only and a shown id is never added twice. The window keeps at most 600 entries and trims whole lines on the side away from the reader, keeping the cursor at the trimmed edge so the trimmed part can be read again. One request runs at a time, and a hint during a pull causes exactly one more pull. A pending newest page and a busy host (503) are asked again after 1, 2, 4, 8 and 16 seconds, then the store waits for the next hint. A refused session kind stops, while a missing transcript file is asked again on the next hint. Failures show fixed wording, never the server's message. `chat/state/turns.ts` folds entries into turns: a user message or typed slash command starts a "You" turn, and everything after it is Claude's turn. Adjacent blocks of one `message_id` join into one message, consecutive tool calls and results fold into one activity group with each result beside its call, a command's output joins its command, a compaction is a divider that nothing below joins across, unknown entries of one type collapse into one counted row per turn, and placement events become dividers at their time. Events from before the window's first entry are dropped while older entries exist, since a page that reaches the end carries the newest events whatever its lines. Every entry appears exactly once and in order.

**Live chat** (28.47, chat mode C11). On a 28.47 host the chat follows its transcript's WS hints (§6, "Live transcript hints"): `wsManager.subscribeTranscript` keeps one subscription per session however many panes show it, keeps at most 16 out at once and queues the rest in order, and sends them again on every reconnect, so the gateway's 1012 close on a resume or restart loses nothing. It matches the daemon's one reply per subscription in order, skipping replies due to subscriptions released before them. A `busy` refusal is tried again after 5, 10, 20, 40 and 80 seconds, then not until the next reconnect. A `refused` one waits for the next reconnect. Neither raises a toast, and a refused subscription frees its slot for a queued one. A `transcript-changed` pulls `after=<newer>`, a `transcript-reset` reloads the newest page, and every confirmed subscription catches up with one pull, waiting for the first page when the confirmation came before that page was shown (lines written between that read and the follower's first pass are part of its baseline and get no hint). The chat still pulls when the session's status or agent session ref changes, which the hints may not cover. While its transcript is not followed (an older host, a subscription waiting for its reply or in the queue, a refused one, or a lost socket) it also pulls on every change of last activity on the status stream. A polite status region says "Claude replied" once for each reply that completes while the chat is open (the window reaches the end, the newest entry is Claude's text, no tool call is open) and "Usage limit reached" once each time a limit appears, never for what the first load shows. A window the newest page replaced (a reset, a native switch, the Latest action) sets that baseline again, so its newest entry is not announced as a reply. The store counts these windows in `generation`.

**Chat rendering** (chat mode C9, read-only). `ChatPane` reads the store through `useChatTranscript`, and its reading surface `ChatReader` shows the turns through `chat/MessageList.tsx`. Turns are `article` elements named "You" or "Claude" inside the `role="log"` column. The owner's messages are plain text in a soft right-aligned `bg-elevated` block that keeps their line breaks, with no border. Claude's prose has no bubble or border: `chat/AssistantText.tsx` renders it through `chatMarkdownToHtml`, the shared Markdown factory's third policy (no raw HTML, so markup shows as text, no images, only http and https links, bare URLs linked, maths and Mermaid on, no editor source anchors, footnote anchors scoped to the message), then DOMPurify with the preview's link rule (`editor/previews/markdown/sanitize.ts`: http(s) links open a new tab with no opener or referrer). Mermaid diagrams render after mount and again on a theme change. Adjacent text blocks of one response render as one Markdown source. Everything that is not prose is muted secondary text that brightens on hover, behind a closed disclosure where it has more to show (see "Chat activity and details" below). A text cut by the daemon's bounds says "Shown in part. The terminal holds all of it." Before the first page the column says the conversation is loading, a refused or failed load shows the store's fixed wording, and an empty transcript says so. A failed later pull keeps the shown messages and shows its wording beneath them. "Show earlier messages" loads the previous page. When the window trimmed its newest side while older pages were read, "Show newer messages" at the bottom moves the reader back to the newest side and reads on to the end. The pane opens at the newest message and stays at the bottom while content grows there (diagrams, maths fonts, newer pages) until the owner scrolls away. Scrolling back to the bottom follows again, and at the end of the conversation it marks the reader as reading the newest side, so later replies trim the oldest entries. Claude's prose renderer (`chat/lazy-assistant-text.tsx`) loads in its own chunk on first use, with the source shown as plain text until then, so markdown-it and KaTeX stay out of the workspace chunk. Keeping the reading position across pages, reloads and restores is described under "Chat reading position" below.

**Chat markers** (chat mode C12). Placement events and compactions show as markers (`chat/Markers.tsx`, wording in `chat/marker-view.ts`): one centred line of muted secondary text with a glyph, its time in the tooltip, no rule, box or fill, brightening on hover, and wrapping at phone width rather than cut. The lines are "Continued from an earlier conversation" or "Continued in a new conversation" with "after /clear", "/resume" or "/fork" when the cause is known, "Moved from <account> to <account>" by label ("another account" for a deleted one), "Resumed", "Conversation compacted" and "Summary of the earlier conversation". The old placement of a native switch ends with its `switched_to` marker and the new one starts with `switched_from`. The marker reaches an open chat live (§5, "Follower"), with one pull and no new entry. When copies of the conversation from before its accounts shared one store are kept beside it (`conflict_copies`), the top of the chat names up to eight of them and says when more exist. The copies are never opened.

**Chat activity and details** (chat mode C13). Everything in a turn that is not prose renders through `chat/SecondaryItem.tsx`, and each item with more to show is a closed `chat/ChatDisclosure.tsx`, the shared `Disclosure` with a muted line that brightens on hover, no border or fill, opened by a click, Enter or Space on its line. Its details render only while it is open, so a long chat holds no hidden tool output in its DOM. Tool activity (`chat/ActivityGroup.tsx`) is one line per group of consecutive calls: a lone call names what it did ("Read build.mjs", "Ran pnpm test", "Ran Get-ChildItem in PowerShell", "Fetched example.com", "search on docs" for an MCP tool), several calls are named once each with those still running and how many failed ("Used Read, Bash, search. 1 failed"). A call with no result runs only while nothing ended it (K15, `chat/state/turns.ts`). A placement event after it (an account switch, a Resume, a native switch), a later prompt or named command, an error, an interruption, or a record of another response marks it stopped: its line reads "Ran node build.mjs. Stopped" and its details say "It stopped before it wrote a result." Its own response's later blocks, other results, notices and records the reader does not know leave it running, and so does a compaction. A result written later for a stopped call joins that call's line wherever it is, even across a turn or a marker (K20): after a switch, Claude Code adds an interrupted result for the call it stopped as the next process starts. The line still reads "Stopped" unless the result says the command succeeded, and a stopped subagent call still says it stopped. When a call joins a lone one, the lone call's line moves inside the new group's, so its open state and focus live in the message list's store (`chat/open-state.ts`, at most 500 toggled lines): the call comes back open and focused, and a group the owner never toggled opens around an opened call. A group opens to one closed line per call, which opens to the input the daemon kept (pretty-printed when whole) and the result's head and tail, with images, documents, loaded tool references and unknown items named by count and type only. The head and tail join directly when they meet and around a "…" line only where text was left out between them. A 28.48 host says which in `tool_result.gap`, since `total_bytes` counts `\r\n` as written while the head and tail show `\n`. On an older host the chat compares the kept bytes with `total_bytes` only when there is a tail, so a whole result with Windows line endings and a tail can still read as cut there. A file path shows its basename, split on either separator so Windows and POSIX paths read alike, with the whole path in the tooltip. An input or result the daemon cut says "Shown in part. The terminal holds all of it." The wording lives in `chat/tool-summary.ts`. Thinking (`chat/Thinking.tsx`) is a closed "Thought for 2.4 s" line that opens to the thinking text as quieter Claude prose through the same lazy Markdown boundary, so maths loads KaTeX's stylesheet. A block with no text says no thinking text was recorded. A command opens to its output and to arguments longer than one line, with "Shown in part" under an output the daemon cut, an error to its message, status, reset time, limit type and retry, and a notice to its whole text when it runs over one line (`chat/item-details.ts`), except a task's notice, whose line is its summary and which opens to the result below it alone (K17). A notice's line wraps rather than being cut, since its end can say how a task ended and touch cannot reach a tooltip (K17 review). Other secondary lines stay one line with their whole text in the tooltip. Unknown records of one type within a turn and a line too large to read (`chat/UnknownEntry.tsx`) open to their type, count and size, never their content, with Show in terminal, which switches the tab to its terminal where the pane offers it. A compaction summary keeps its marker line and opens to the summary as prose, with "Shown in part" when the daemon cut it. Against a host before 28.48, which sends no cut flag, an output or summary that comes within three bytes of its bound (4 KiB, 16 KiB) reads as cut. An interruption, an image and a placement event stay plain lines. At the top of the conversation `chat/ConversationNotes.tsx` shows, once each, a notice when the pages saw records from a Claude Code version the projection was not checked against (every version while `CLAUDE_TRANSCRIPT_CHECKED` is null) and a closed "N records are not shown in the chat" line that opens to the hidden labels by count, at most twelve (`chat/conversation-notes.ts`). Hidden counts come per page, so they are shown once per conversation, not per turn, and can be high by at most one page at each trimmed edge of the window.

**Chat code blocks** (chat mode C14). Every code block in Claude's prose, thinking and compaction summaries included, renders through `chat/CodeBlock.tsx` on the preview's soft code fill with no border. A quiet line inside the block names the fence language as written and offers Copy, always shown so it needs no hover and is reached with Tab. On a coarse pointer Copy is at least 32px tall with the same text size, so a thumb lands on it rather than on the code. Copy puts the code exactly as written on the clipboard (the fence content without markdown-it's closing newline) and reads "Copied" for two seconds. A failed copy says so in a toast. The line is not selectable, so selecting across the block takes only the code. The code shows as plain text at once and is coloured once it first comes into view, one block at a time, by Monaco's own tokenisers loaded with the editor's chunk (`chat/colorize.ts`). No other highlighter is used. Monaco's `colorize` markup rewrites whitespace and special characters, so it is only used to load a language's tokeniser. `monaco.editor.tokenize` then marks where each run starts, and every run's text is cut from the source, so a coloured block reads and copies exactly as the plain one. Tokens that do not fit the source leave the block plain. Runs take the editor theme's six rules (comments, strings, numbers, keywords, types, functions) as CSS classes over the same theme tokens, so a theme change recolours them with no new tokenising. A fence name resolves to a Monaco language by id, alias or file extension, ignoring case, plus `zsh`, `golang` and `objc`. No name, plain-text names (`text`, `txt`, `plain`, `plaintext`, `console`, `output`, `terminal`), unknown languages and blocks over 2,000 lines or 200 KiB stay plain. Mermaid fences remain diagrams. Tool inputs and results stay quiet monospace text, not code blocks.

**Chat HTML, SVG and artifacts** (chat mode C19). A fence named `html`, `htm` or `svg` (any case), not blank and at most 512K characters, renders inline in its block's fill, under a line with the language and "Show code". SVG is an image from a `data:` address, so its scripts never run and it loads nothing. HTML runs in the HTML preview's own sandboxed frame (`sandbox="allow-scripts"`, no same-origin), from the compact variant `InlineHtmlPreview` in `HtmlPreview.tsx`. Its document comes from the chat mode of `html-preview-document.ts`: a meta Content-Security-Policy first in `head`, then a small script that posts the content's height, then the model's HTML in `body`, unparsed. The browser's parser folds the source's own `html`, `head` and `body` tags into these, so nothing in the source comes before the policy. The policy is `default-src 'none'` with inline scripts and styles and `data:` images, fonts and media only: no connections, frames, workers, form posts, base URL, plugins or external resources. None of the editor's source locations, scroll or find bridges, worktree assets or maths are added. A meta policy cannot stop the frame navigating itself, and the sandbox keeps that inside the frame. The frame's height follows the posted content height on its own channel, at least 16px and at most 60% of the viewport, past which the document scrolls inside. Each report also carries the frame height it was measured in, and the document posts again when the frame is resized. A document sized by its own viewport (`100vh`, `height:100%`, `50vh`) would measure whatever frame it is in, so `chat-frame-size.ts` gives it a fixed height instead, 400px or 60% of the viewport, the smaller: a document as tall as its frame from the starting or fill height, or as tall as its frame at a height it did not report, is tried at that height, and two reports in different frame heights that change by the same share of the frame or the same amount over it hold it there. The document keeps its own paper ground, as artwork. A surface under the remote app's policy loads frames through `/preview.html`, as the mobile file preview does (`ChatFrameShell` in `chat/frame-shell.ts`), and the chat document's own meta policy then binds after `document.write`. No surface sets it yet, since the phone layout and the remote app offer no chat. At most four HTML frames are live in a window (`chat/frame-slots.ts`). A frame within 300px of the visible part of the chat takes a free slot, or one from a frame out of view, and keeps its slot until it is 900px away or a frame near needs it. A frame near never takes another near frame's slot, so documents that change the layout cannot trade a slot back and forth. A block without a slot shows its code with "Preview", which takes a slot at once. "Show code" shows the ordinary code block with Copy and "Preview", and that choice holds until Preview. An SVG that fails to load stays code. Links in Claude's prose to `https://claude.ai/artifact/<id>` (1 to 128 letters, digits, `_` or `-`) or `https://claude.ai/code/artifact/<uuid>` also show as cards below that block of prose, each once and at most eight (`shared/src/api/artifacts.ts`, shared with the archive writer). Only https on the exact host `claude.ai` with no user, password or port counts. A card opens the canonical address built from the id in the browser through `openBrowserLink`, never inside Puddle, and the link in the prose stays as it was. The two URL shapes are surveyed, not confirmed against a real session (fact R23). No wire shape changes.

**Chat reading position** (chat mode C15). The store's window (600 entries, pages of 100) is all the DOM holds, so a chat of any length renders at most 600 items. Each turn uses `content-visibility: auto` with a remembered intrinsic size, so turns off screen skip rendering. The browser's own scroll anchoring is off in the chat. Instead `chat/scroll-anchor.ts` keeps a few anchors: the first item that reaches below the top edge of the view and the items after it. After any change above them (an older page prepended, a trimmed edge, a diagram, a font or a turn that rendered for the first time) the pane moves its scroll by exactly what the first anchor still shown moved, and keeps those anchors until the owner scrolls. At the bottom of a window that reaches the end it follows the newest message instead. Away from it, a small "Latest" island floats at the bottom of the view without taking any height. It scrolls to the end, or reloads the newest page when the window stops short of it. "Show newer messages" stays beside it and reads on from where the reader is. The reading position is kept per pane and tab in a named view store, `chat:<key>` (`chat/view-state.ts`): the line cursor and id of the first anchored item and its offset, or "at the newest message". It joins desktop recovery and window handoff, and in a browser lives in session storage for the tab. A chat that opens with a saved position and a store that has loaded nothing reads the page after that cursor, then the page before it, and puts the item back at its offset. No wire shape is added. A cursor that no longer matches the file, pages from different conversations or nothing to show load the newest page instead, and a failed earlier page keeps the saved part with "Show earlier messages" to try again. A busy host or a pending page keeps the saved position and asks again after the usual growing delays, then on the next hint. A live hint that arrives during the restore never turns into a reload: it is applied to the restored window once that is set. A transcript reset or "Latest" still loads the newest page. A window restored in the middle waits for "Show newer messages" or "Latest" before reading on. Items that arrive after the last one shown fade in over 120 ms. The first window, a replaced window, older pages and trimming fade nothing, and reduced motion removes the fade. Tab moves between panes do not carry the position, and opened disclosures are not kept across a reopen.

**Chat reveal** (memory and history M10a, no wire shape). A navigation to `/project/:id/session/:sid` may carry the one-shot router state `{ chatReveal: { session, cursor } }` (`chat/reveal/state.ts`). The cursor never goes in the URL. The workspace's navigation run waits until the session is listed and the host's version read has settled, then opens the session's tab once, storing its chat view as the toggle does (the phone stores its chat choice by the phone's own rule: no choice when the session would show the chat anyway, so a later change of the default still applies), and clears the state from the history entry with one `history.replaceState`, never through the router or the desktop bridge. A version read that failed opens the session as without a reveal and says "This chat could not be opened at that message." in a toast. A session that can only be a terminal there opens as without a reveal and says "This chat can only be shown as a terminal here, so it did not open at that message." A store a pane already holds reveals at once. Otherwise the one pending reveal waits until the session's pane takes the store, and the next history entry drops it. `ChatStore.revealAt` publishes `pending` with the old window in place, aborts whatever runs and replaces the window with the page after the cursor and the page before it, in one snapshot with the outcome `shown`. Nothing automatic replaces a pending reveal: hints and a transcript reset wait for it and pull once after. Latest and sending a message cancel it. A stale or refused cursor settles `changed`, a busy host or a pending page `busy`, and anything else `failed`. A failure keeps a held window exactly. A pane with no window opens at the owner's saved place, else at the newest page, and nothing retries. The pane that shows the chat (`ChatReader`) says what happened: a revealed item a quarter of the way down, with a fill that fades over 1.5 s (a static fill under reduced motion, cleared at the next key, click or wheel in the pane) and the polite announcement "Showing the requested message.". Focus moves to the chat only from inside it. A failure shows one quiet line above Latest, "This chat has changed since that message was found, so it did not open there.", "This chat cannot be read right now, so it did not open at that message." or "This chat could not be opened at that message.", until the owner's next scroll, key or click in the pane or the next reveal. A `shown` reveal the pane cannot put on screen (no item holds its entry, or the pane has no height at that moment) shows the last of these lines, with no fill, no announcement and no focus move. The owner's place is saved before the window changes, and a save hold then skips every save until the owner scrolls after a wheel, pointer, key or touch in the pane, or asks for Latest, so a reload opens at the owner's place. A reveal into a session another desktop window shows opens there with no reveal until M10d.

**Delivery readiness and the draft guard** (chat mode C16a). `wsManager.isReady(session, term)` is true only while the socket is open and the terminal's replay has arrived, and `onReadyChange` reports each change. It is false through every re-attach (a resume, restart, migration or reconnect). `useTerminalInputReady` includes it, so the phone composer and the terminal keys disable themselves while a terminal reconnects. Input sent through `sendTerminalInput` (and the touch menu's Paste) to a terminal that is not ready throws "The terminal is reconnecting. Nothing was sent." over the local socket and the remote transport alike, instead of being dropped, so the phone composer keeps its draft. Keystrokes typed into the xterm itself are still dropped until the replay, as before. `Terminal.tsx` registers a draft reader beside its encoder, and `readTerminalDraft(session, term, agentType)` reads what Claude's TUI shows in its composer through `terminal/ripple/tui-draft.ts`: `idle` only for Claude's composer marker between two composer borders within four rows of the bottom of the live screen, holding nothing but dim placeholder text, `draft` with the typed text, and `unknown` for everything else (a numbered option highlighted with `❯` anywhere on screen, another composer mode, another agent, an empty buffer, a replay in progress). It reads only from a ready terminal whose screen has not changed for 200 ms, including output received but not yet parsed, and waits at most one second. The guard fails closed: a wrong guess blocks the chat's Send, it never sends. The composer and dialog layouts are unconfirmed until facts R9 and R19. The chat composer (C16b) uses it.

**Sending from the chat** (chat mode C16b). Below the list of an interactive Claude Code chat lies one composer field on an opaque ground band, over the bottom of the list. The header lies on the same band at the top. Neither blurs what scrolls behind it. The list keeps room for it below its last line, and "Latest" floats above it. Headless and archived sessions have no composer. Enter sends on a desktop, Shift+Enter adds a line and IME composition never sends. With a touch screen Enter adds a line and the Send button sends. Escape leaves the field and never interrupts. Send is ordinary bracketed-paste input with Enter in one write to the agent terminal (`sendTerminalInput`), never an automated ask. It fails closed (`chat/composer/send-gate.ts`): it is enabled only when the terminal is ready, the session is not starting, no permission prompt is known, Claude is not `waiting_input` with an open tool call, and the draft guard reads `idle`. Otherwise Send is disabled and a quiet line says why: "Reconnecting. Your draft stays here.", "Claude is starting.", "Claude is waiting in the terminal, probably for a permission." or "Claude is showing something in the terminal." with Show terminal. A half-typed draft in the terminal's own prompt blocks with Show terminal and "Send after it", which sends once with that draft in front. The guard is read again immediately before the write, and the write happens only if the gate still opens. Text with control characters other than tab and newline, and text over 64 KiB, is refused. A message starting with `/` is sent like any other, with the hint "Commands that open a menu need the terminal." While Claude runs, Send stays open when the guard reads its idle composer and Stop sends ESC. A stopped session shows Resume in place of Send, and nothing is sent after the resume by itself. The draft is the phone composer's (`puddle.phone.draft:<session>:<term>` in session storage, through `chat/composer/use-composer-draft.ts`), so it follows the session between layouts. The draft and the pending list are each held once per window (`chat/composer/keyed-store.ts`), so two views of one session share them instead of overwriting each other in session storage. On Send the text leaves the field for a pending bubble (`chat/composer/pending.ts`), kept in session storage under `puddle.chat.pending:<session>:<term>` (at most eight) until a user entry with the same text (whitespace normalised) appears that was not already shown at the send and is not older than the transcript's newest record at the send, shown or not (the tail's `last_at`, so a window scrolled away from the end never matches an older identical message). When that newest record was not shown, the entry must be strictly newer, and a send from such a window with no known newest time is refused with "Wait for the newest messages to load, then send again." "Send after it" pastes a space before the message, and its bubble waits for the one entry that holds the terminal draft and the message, wherever in the draft the paste landed. "Put back in the composer" returns only the chat's own text. A bubble says "Sending", or "Queued" when Claude was working. One not seen within 30 s of Claude waiting or stopping says "Not seen in the conversation yet. Check the terminal." with "Put back in the composer". The write goes through `sendTerminalMessage`, which refuses a message with a line break unless xterm wrapped it in paste brackets (Claude's TUI turned bracketed paste on), because without them each line would arrive as a separate message: "The terminal is not taking pasted lines as one message. Nothing was sent. Use the terminal." Only Puddle's own refusals (`isTerminalRefusal`: not attached, reconnecting, no paste brackets) prove that nothing was sent, and only they put the text back in the field with that refusal's wording (`chat/composer/delivery.ts`). Any other failure, such as a lost remote reply, may have reached Claude, so the bubble stays and the chat says "Delivery is uncertain. Check the terminal before sending again." An error's own message is never shown. Nothing is ever resent automatically. The screens, the one-write submit and the transcript's record of a pasted message are unconfirmed until facts R9, R16, R17, R18, R19 and R24.

**Working, waiting and limit states** (chat mode C17). One pure function (`chat/activity.ts`) reads the session's status, its `limit_reached_at`, the transcript's tail, `native_sync`, a known permission prompt (an open `pending_prompt`, C23), the current launch and the draft guard's last reading, and decides what the chat says, checking these rows in order. The launch starts when the pane sees the agent turn live again or enter `starting` (a first sight of `starting` counts), and settles at its first `waiting_input` or when the tail's newest record changes. When the launch began before any tail loaded, the first tail is its baseline, not a new record. A launch not settled after 8 s, or a screen the guard reads as `unknown` while Claude waits with no open call and no known prompt, shows a banner "Claude is waiting in the terminal." with Show terminal, and the unsettled launch also blocks Send. While `running` or `waiting_input`, a guard reading of Claude's composer (idle or holding a draft) ends that wait, because a resumed TUI at its prompt fires no hook and writes no record. This covers a trust dialog after a move to the other account. Otherwise `starting` reads "Starting". `running` reads "Running <tool>, <elapsed>" for the newest open call (an MCP tool as "<tool> on <server>"). The open calls are the tail's, less those the chat knows ended (`chat/stopped-tools.ts`, K15): a call whose result or stop the shown entries hold, or one older than the newest placement event, since the daemon's tail reads only the newest records and knows no events. Without an open call `running` reads "Thinking" after a user message, a result or thinking, and "Working" otherwise. A known prompt shows the prompt card (C25, below) while `waiting_input`, and while `running` until the pane has seen the status reach `waiting_input` since that prompt opened, since the prompt hook reports the dialog before the status turns. Once Claude runs again after waiting, the dialog was answered (the owner keeps the prompt until the call's close), so the running line shows. A new permission prompt starts this again, and the owner's notice that replaces an answered prompt keeps it. When the notice replaces a prompt this window answered with a `sent` reply, the notice itself proves the answer, so the running line shows in either order of arrival. Notices from other sources do not count. A spell of unknown prompts (the field absent, such as a dropped socket) keeps what the pane saw, and only an explicit null forgets it. A pane that first sees a prompt while `running` shows the card until the status turns. Send stays blocked while the prompt is reported. Without one, `waiting_input` with an open call, by the same rule, reads "Claude is waiting in the terminal, probably for a permission." as a banner with Show terminal. `waiting_input` otherwise says nothing, and a stopped session reads "Not running" beside Resume. The line is one row of muted text with a static status dot above the composer, with "(approximate)" when `native_sync` is `fallback`. Nothing on it animates. A usage limit shows beside any row as a banner: the session's own `limit_reached_at`, or the tail's `rate_limit` error unless its reset time has passed or it is no newer than the tail at the latest launch. It reads "Usage limit reached." with "It resets at 15:30." (or "on 8 Dec at 09:05") when the tail knows the reset time, and offers "Continue on <account>" for the first account of the same agent the session menu lists that is signed in, other than the current one. That opens the same `MigrateDialog` as the menu, and the menu and banner share `workspace/sessions/migration/targets.ts`. With no signed-in target the banner names no action. A limit on one model says which while the tail's error names its `limit_model` (28.71, K19, §5): "Fable limit reached on b." with the same reset and refusal wording after it. The account is named only for a limit known to be the session's current account's: its own `limit_reached_at`, or a tail error written after the latest launch whose baseline the pane saw. While a switch runs the session may already name its target, and a chat opened after a switch, before the new account wrote anything, may still show the old account's error, so both read "Fable limit reached." without an account (K19 review). The tail's model counts only while its error still holds the limit by the rule above. Otherwise the words stay "Usage limit reached.". On a local or SSH host at 28.71 or later the banner asks `GET /api/sessions/:id/continue-capacity` once per limit and model (`chat/use-limit-offer.ts`, no polling, the account change event marks the answer stale) and offers "Continue on <account>" only for the first signed-in account in the menu's order with capacity left for that model (`chat/limit-offer.ts`). When every other signed-in account is known to have none, the same line ends "No other account has capacity left for Fable." (or "… left." when every window counted), unless a refusal already explains why nothing moved. An unknown capacity or a failed read offers nothing and says nothing, and the session menu still lists every account. While the first answer is on its way an invisible action keeps the offer's place, so the text does not move, and the text carries the action's vertical padding, so the banner keeps one height with or without an action. A remote transport or an older host keeps the earlier offer. No action types `/model`, and nothing changes the session's model. Archived sessions show none of this. Banners are small outlined islands on the composer's band, which also stands below a read-only chat when it has a line or banner. The composer leaves out a send reason the line or a banner already gives. The guard reads once a second while Claude waits or a launch has not settled, and its last reading was `unknown`, so the banner clears soon after Claude's composer returns. The 8 s threshold, the waiting heuristic, the reset time's unit and the move to the other account are unconfirmed until facts R7, R14, R15, R24 and R28.

**A switch as if it never happened** (28.67, K3). While a session carries `account_switching` (§5, "A switch in progress"), every view reads it by that status (`workspace/sessions/shown-status.ts`): the sidebar, the collapsed rail, the tab strip, the phone's session picker and actions and the chat project list keep the glyph it had, and `sessionLifecycle` offers no Resume, also for a switch decided after the agent exited. The chat keeps its line, shows no waiting banner and no "Not running", and its limit banner reads "Usage limit reached. The chat is moving to another account." (or only the second sentence without a known limit) with no action. Send waits with "The chat is moving to another account. Your draft stays here.", which the banner already says, so the composer leaves it out, and the draft stays in the field. When automatic continue refused or failed to move the session, its notice carries `auto_continue_reason` and the limit banner adds "Puddle did not move the chat to another account." and that reason, still offering Continue on. Each window keeps the newest reason per session in memory (`chat/limit-refusal.ts`, 64 sessions) and shows it beside the session's limit when it arrived after that limit was recorded, allowing five minutes for a host clock ahead of the browser's. A window opened after the notice shows the ordinary banner. Each `status` message says whether a switch runs, so the first one without the field ends it in every window and on the phone, and a reconnect reads the sessions again. In the chat, the first user message after an `account_switch` marker that carries `continue_sha256` folds into that marker when the SHA-256 of its whole text, trimmed, is that digest and nothing came between them but records the reader does not know, notices and a result for a call that this marker's own process replacement stopped, or one that says it was interrupted (`state/turns.ts`, K20 and its review). Claude Code writes that result itself as the target starts, before the message, so it says nothing about the turn after the marker. The link to the call is enough, so the fold does not depend on the interrupted mark, whose key was read from the 2.1.303 binary and not yet seen in a real record. A switch by hand that continues a stopped turn records the digest as an automatic one does, so its message folds the same way. A later marker, such as the `resumed` of an ordinary Resume after a target that ended at once, or a reply or tool call from Claude, ends the chance, so a matching message the owner typed then shows as a bubble. An account switch marker reads "Moved from <account> to <account>" whether or not it carries `continue_sha256` (K17 review). The switch records the digest before Claude writes the message, and a failed switch drops it from the same event afterwards (K4), so a line worded from the digest would change after its first paint. The folded message only adds "Puddle sent “<message>”" to the tooltip, and a failed switch only takes that away again, with its notice. A `resumed` marker that carries `continue_sha256` (28.68, the Resume that sent a failed switch's kept message) folds its message the same way and keeps the line "Resumed" with the same tooltip. Two more checks keep the owner's own messages (K5): a record this window's own pending message matched never folds (the window remembers the newest 32 such entry ids per session in session storage, `composer/pending.ts`), and a record written more than two minutes after its marker never folds, which is how long the daemon gives a switch's target to be ready before it calls the switch failed. That time runs from the target's start, after the marker, so a target that starts slowly can write the message later, and it then shows as a bubble. A record without a time does not fold either. A record of the window's own with a marker's digest, written within those two minutes after it, is also pinned once per marker in local storage under the transport's scope (`composer/own-pins.ts`, K6), so later sends, a tab moved to another window or an app restart that serves the frontend on the same port do not let it fold. Local storage belongs to the frontend's origin. The desktop app takes each local or SSH host's port afresh when it starts, so a host served on another port after a restart starts without its pins, and its own message can fold again. The pins are written only when such a record is seen, at most 256 per frontend origin, shared by every host that origin serves over time, the oldest dropped past that, and a later send never displaces one. A message pending since before the window saw a switch begin is never sent again, and the old owner stops before the switch's marker is recorded, so a record with its text written after the newest account switch marker is Puddle's continue message: it still removes the bubble, but is neither remembered nor pinned as the window's own (K6 review). A chat already open in another window reads them when it opens again, and a message typed in the terminal tab is never pinned, so either can still fold. In each doubtful case the message shows as a bubble. A message whose text differs, one with other parts or a cut text, and every later message show as before. This assumes Claude Code writes the positional prompt of `--resume <ref> <prompt>` unchanged as its first user record. If not, the message shows as a bubble, as before. The terminal view is unchanged. An `after` page that reaches the end lists every account switch marker from its oldest event on, so one it no longer lists was withdrawn and leaves the chat (`chat-store.ts`). A message sent from the chat that was pending when the window saw the switch begin (`account_switching`, while Send waits) and still is when a newer account switch marker arrives reads "Not delivered before the move. Send again?" with Put back in the composer, at once instead of after 30 s (`composer/pending.ts`, F16). Only when no user message or command that the window could not match sits after the message's send and no later than that marker (K5): such a record may be this message in another form, such as a paste placeholder, so the message then turns overdue after 30 s as before, which never says it was not delivered. It is never sent again by itself. A message sent after a switch ended is never offered back, even when the marker, recorded before the target's launch, reaches the page only after the send, so one click cannot make Claude receive it twice. A window that did not see the switch begin lets such a message turn overdue after 30 s, as before. The window title's waiting count, a tab title template's `${status}` and the dashboard's project counts read the shown status too, and a status message that does not change it asks for no catalogue refresh (K5), except the first one without `account_switching`, which refreshes once even on the status the switch held (K5 review). The first status message a page sees for a session asks for none when it carries `account_switching`, since the catalogue the page loaded holds the status from before the switch (K6). The host's catalogue aggregate counts the stored status, so a refresh during a switch for another reason still counts the old owner's stop until the switch's own `sessions-changed`. Nothing here adds a timer or a request.

**Subagent conversations** (chat mode C18, hosts with application 28.49 or later). A subagent call (`Agent` or `Task`, or a call with `subagent`) whose result names its agent id shows a closed "Subagent conversation" line under the result, inside the call's own details (`chat/SubagentGroup.tsx`). Opening the line asks for the subagent's newest page with `agent=<id>`, through its own chat store kept apart from the session's and shared by panes showing the same call. Nothing is asked before. "Show earlier messages" and "Show newer messages" read further pages. The subagent's turns render as the chat's own, one step larger than the call's details, and their lines keep their open state in the list's store. It pulls newer entries when the session's own window moves on, with no hints or polling of its own. A call without a result says "The subagent's conversation can be opened once it finishes.", a result that names no subagent says so, and an older host says "Update the host to read the subagent's conversation here." A call inside a subagent offers nothing further, so conversations never nest. The pane restores and fades only the session's own items. It anchors on them too, except while an open subagent starts above the reading line: then the subagent's own items at the reading line anchor, or its end once the reader has passed them, so an earlier page, a pulled newer page or a turn rendered for the first time inside it never moves the text being read. Which result key carries the agent id is unconfirmed until fact R6.

**Permission prompt card** (chat mode C25). While the session carries an open `pending_prompt` (28.50) and the activity rows above show it, a small outlined island above the composer stands where the waiting banner would (`chat/prompts/PromptCard.tsx`, decisions in `chat/prompts/prompt-card.ts`). It names the tool ("Claude asks to use Bash", an MCP tool as "<tool> on <server>") and shows the hook's bounded preview: the command, paths with their byte lengths, the URL or pattern, or MCP key names, never file content. The command, each path and the target are drawn whole (`chat/prompts/PromptPreview.tsx`): wrapped, never with runs of spaces collapsed, left to right with `dir="ltr"` and `unicode-bidi: isolate-override`, so they keep logical order as the terminal draws them. The command box scrolls after 8rem, about eight lines, so only its first lines are sure to be seen. The owner answers only a fingerprint with no line feed, so blank lines can never push the bound line out of view. It attaches to the newest call without a result that has the same input digest, else to the newest call of that tool without a result, including the tail's open calls beyond the window, else to the newest finished call with that digest, and marks it in `data-chat-prompt-call`. Claude often repeats an identical call, so whether the attached call already ran never decides what the card offers. On a 28.51 host a permission prompt offers Approve, Deny and Answer in terminal. Approve and Deny send the shown prompt's id once to `POST /api/sessions/:id/prompt/answer`. The outcome is recorded before the request and kept per session in session storage (`puddle.chat.prompt:<session>`, tool name, digest, choice and state only) and in the window's memory for the latest 32 sessions, so a second click, a second view, a remounted card when storage refuses the write, or a reload never sends it again. A `sent` reply reads "Answered. Waiting for Claude." with Show terminal, also once the owner replaces the prompt with its notice for the same call. Any 4xx reply (every 409 refusal) typed nothing and turns the card into "The chat could not answer this prompt, so nothing was typed." with Answer in terminal, which opens the terminal view. A 502, another server error or a lost connection may have typed the key and reads "The answer may not have reached Claude. Check the terminal before you answer." Nothing is retried. When the clicked button goes, focus moves to the card's remaining action. A notice, a permission prompt without a tool name (the owner refuses every answer to one), `AskUserQuestion` and `ExitPlanMode` (until fact R11) and a 28.50 host offer only the terminal. Answer in terminal and Show terminal appear only where the pane can show the terminal. That action stands at the far end of the action row in every view, so Approve never appears where it stood when a new prompt arrives. Send stays blocked throughout. With prompts unknown (the field absent: an owner without prompt hooks, every win32 host, a dropped socket) no card shows and the waiting banners of C17 decide. The dialog's screen and keys are unconfirmed until facts R8 and R9, and no real launch reports prompts until fact R12 sets the hook gate.

**Attachments in the chat** (chat mode C27). An interactive chat's composer offers Attach beside its field when the host has application 28.52 and the browser talks to it directly (local or SSH). A remote transport offers none until the remote review (C33), and an older daemon none, since it would ignore `destination` and write into the worktree root. Files dropped anywhere on the chat, picked with Attach or pasted into the field (a paste that also holds text stays text) go in one `POST /api/worktrees/:sid/upload?destination=uploads` (`uploadAttachments` in `lib/queries/worktree-queries.ts`), images included, so a dropped image keeps its name. Before anything is sent the batch is checked against `ATTACHMENT_LIMITS` (`chat/attachments/attachments.ts`): a folder or a file over 64 MiB is refused by name and the others still go, and more than 20 files, or a request over 128 MiB, refuses the whole batch. The request size counts the form's own framing as the daemon's Content-Length check does: 512 bytes per request and, per file, 512 bytes, three times the name's UTF-8 bytes and the type's bytes. Each returned path is inserted only when it is one name directly under `uploads/` made of letters, marks, digits, `.`, `_`, `-` and spaces, the daemon's own name rules, and a path holding a space is put in double quotes. The paths go into the draft at the caret, joined by spaces with one space after them, and nothing is sent. One batch runs at a time with "Attaching N files…" and Cancel. Files dropped, picked or pasted while it runs are not attached, and the status line and the batch's final note say so. Cancel, or any connection change while it runs (the socket closing, another transport or generation), aborts it and inserts no path. Files the daemon already wrote may stay in `uploads/`, so the note says to check `uploads/` before attaching again, or, when the reply had already arrived, that the files were saved there. With the socket already down nothing is sent and the note says nothing was attached. A 4xx reply says nothing was attached, since the daemon removes what the request created. Any other failure says to check `uploads/`, and no error's own text is shown. Nothing is retried. When a reply carries `uploads_tracked: true` the chat says once per session in that window that `uploads/` is tracked in this worktree and new files there may not show in git status. While files are dragged over the chat its field fills as on hover, with no border, and a line under it says a drop attaches them. The placeholder stays "Message Claude", so the drag has one indicator. Whether Claude reads a PDF and an image by such a relative path is fact R29, unconfirmed.

**Model and effort in the chat** (chat mode C29). An interactive Claude Code chat shows a header at the top of its pane when the host has application 28.54 and the browser talks to it directly (local or SSH). It lies in a translucent band above the list, and the list starts below it. It reads `GET /api/sessions/:id/agent-settings` (`lib/queries/agent-settings-queries.ts`) and shows Model and Effort menus (`chat/header/`): Default, the catalogue's entries and, for the model, "Other model…", an inline field whose name is checked by the shared model schema before it is sent, so an option-like name never leaves the browser. A choice is stored with one `PUT` and is never typed into Claude. Beside the menus the header names the model of the newest assistant record ("Claude answered with …") when the choice is Default or does not match it. A change made while Claude is live (starting, running or waiting for input) offers "Apply now". It is disabled while Claude starts or runs, with "Apply once Claude finishes this turn.", while the draft guard sees text in Claude's input ("Apply once the text in Claude’s input is sent or cleared."), and while a message the chat sent is still pending ("Apply once your last message shows in the chat."). It opens the runtime dialog with its own title, which inspects the runtime and restarts it once with that inspection's fingerprint, so the dialog names what the restart stops. Immediately before the restart is sent the dialog takes a fresh guard reading and refuses, sending nothing, when it shows text or a message is pending. An unread screen does not refuse, since the restart types nothing into it. A change made while Claude is stopped says it applies on resume, since the resume reads the stored choice. Before the restart is sent the window keeps, in session storage, the transcript's newest timestamp, the newest loaded entry and the applied model. Until the replacement is observed the restart counts as sent with an unknown outcome: after a failure or a lost reply Apply stays offered with "The last restart may already have applied this choice.", and nothing is resent. A session seen stopped in between settles it, since its resume reads the stored choice. The first assistant record after the Apply that names another model shows "Claude answered with X, not Y." with "Use the default model" and "Dismiss". Without a timestamp only records after the entry that was newest at the Apply count, and none at all when nothing was loaded, so a record already loaded at the Apply is never compared. A matching record settles it. The match treats an alias as a dash-separated part of a full id, pending fact R27. When `choose` is `runtime_outdated` the menus are read-only with "Update the runtime to choose a model", and "Use defaults" clears a stored choice. A resume refused with 409 `launch_options_unsupported` says beside Resume, in fixed words, to update the runtime to resume the chat with its model and effort, or to use the defaults above when the header offers them. A refused save keeps the stored choice and shows fixed wording, never the error's own text. Remote transports and older daemons show no header until the remote review (C33).

**Sidebar multi-selection.** Live sessions are multi-selectable in both the expanded right sidebar and its collapsed rail. An ordinary click establishes the range anchor while keeping its normal navigation, Shift-click selects the inclusive visual range without navigating, and ⌘/Ctrl-click toggles one session; the selection uses the theme's selection fill and survives collapsing or expanding the sidebar. Right-clicking a selected member replaces its single-session lifecycle menu with a batch menu (`Archive all`, with the selection count), while right-clicking outside the selection first selects only that session. Dragging any selected member carries the whole selection to either archive target under a validated companion `application/x-puddle-sessions` payload and shows a count drag image. A multi-drag does not reorder the list; the grabbed session's existing `application/x-puddle-tab` payload remains beside it so a pane drop can still open that one session.

**Save follows logical tab focus** (decision 2026-08-10): the save shortcut always targets the focused pane's active tab — an ordinary file saves its shared buffer, while an untitled draft opens save-as only when that draft itself is active. The shell captures the shortcut before Monaco because clicking a draggable tab chip can change logical pane focus without moving `document.activeElement`; a Monaco editor in another pane must never save merely because it retained the DOM caret.

**Tab close follows the same focus**: keyboard closure of an editor tab invokes
that tab's existing close control and discard dialogue. Dirty files, including
retained native drafts without a Monaco model, require explicit discard; untitled
tabs use the workspace's draft-deletion dialogue. While the lazy close control is
loading, closure waits for it rather than bypassing review. Closing terminal tabs
only removes their views and does not stop their sessions.

- **File explorer** (the Files navigator): the tree is always bound to exactly one worktree — there is no merged project-wide view. By default it **follows the active session** (via the shared sidebar binding above): switching session tabs switches the tree to that session's worktree. The sidebar pin locks the binding to a chosen worktree (so you can read session A's files while watching session B's terminal); unpinning re-enables follow-the-session. The row for the file open as the active editor tab (when that tab belongs to the bound worktree) carries the `bg-elevated` active fill, so the currently-open file is highlighted in the tree. **Folder rows carry their own name as a tooltip**: directory names are the ones that run long (dated or slugged directories), and in a narrow tree an elided folder name has nothing else in the row to read it from, while an elided FILE at least names itself on the tab it opens.
  - **Git decorations**: `GET /git-status` (a whole-worktree `git status --porcelain` map, polled like the diff view) drives per-row colour + a one-letter badge — `U`ntracked/`A`dded (success-green), `M`odified/`R`enamed (warning-amber), `D`eleted/`C`onflict (interrupted-red); ignored-but-present files dim to `fg-muted` with no badge, and a folder is tinted by its highest-priority descendant. The status set is a distinct `GitStatus` schema (not `DiffStatus`), which the tree also uses for the folder roll-up.
  - **File-type icons**: a locally bundled Material Icon Theme SVG subset, matched by filename, configuration prefix and extension (including compound TypeScript declaration suffixes), with upstream colours and a muted generic fallback. Ignored icons are dimmed. Editor tabs reuse the same file-type icons before their titles, including external files and diffs; untitled drafts use their displayed name. Linked/locked preview markers remain alongside the type icon. The navigator uses filled folders in the theme foreground colour, muted disclosure arrows, 16px nesting, inset rounded neutral selections and borderless hover fills; normal/compact rows are 30px/26px at the base UI scale, with 8px gaps between icons and labels. Git colours apply to filenames, status badges and folder icons (including descendant roll-ups); symlink folders retain a link overlay.
  - **Symlinks**: `/tree` resolves a symlink to its target kind, so a link to a directory is explorable and a link to a file opens; the entry carries a `symlink` flag and the tree draws the link icon at the symlink's own row (its children keep their normal icons). Symlinks are **followed even when their target is outside the worktree** (read + write) — a symlink is a real object the user placed in the worktree, and puddle runs as that user. The containment guard (`containedPath`, shared by every file route and the terminal-link `/resolve`) rejects only lexical escapes: absolute paths and `..` climbing above the root. Because `..` normalises lexically _before_ any link is resolved, following a symlink reaches exactly its target subtree, never a sibling or parent outside it. Only a broken/unresolvable link (or a non-file/dir target) stays a non-expandable `symlink` leaf.
  - **Context menus** (files, folders, empty space): the scrollable tree leaves 2.5 row heights of blank space below its last entry, scaled for normal and compact density, so the root menu stays reachable even in long lists. Menus match VSCode within the remote-web model: Copy Path / Copy Relative Path, Cut / Copy / Paste, Rename / Delete, Download; folders and empty space add New File / New Folder plus **Open Terminal in Directory** (a new terminal in the current worktree, `cd`-ed to that directory — the worktree root for empty space). Every path-backed editor tab (`file` or `external`, never an untitled draft) opens those same file rows on right-click, plus **Reveal in Filetree**: when the file's absolute path is already inside the visible Files root, that root stays put and the tree expands/selects the root-relative path (including generated PDFs below the local `.puddle`); otherwise a worktree file binds Files to its owning worktree and an external file temporarily rebases Files to the file's containing directory before selecting it. Choosing **Rename… on a tab edits the filename inline in that tab chip** (basename selected; Enter or blur commits, Escape cancels), renames it on disk, and retargets every open live view of the same buffer while preserving unsaved text and undo history; it does not move focus into the Files sidebar. Local-host frontends add **Reveal in Finder / File Explorer / File Manager** (protocol 24.2) to file/folder rows, empty space and path-backed tabs. It acts on the clicked entry: folders open in the native file manager and files are selected in their containing folder. Absolute paths follow the effective worktree or browse root, including external tabs and symlinks. The browser and Electron shells share the authenticated frontend-local `GET/POST /frontend/file-manager` route; only an actual local connection advertises the capability, never an SSH frontend merely served at localhost. The POST rechecks browser authority after path inspection, bounds concurrent dispatch, passes literal arguments without a shell and reports failures as toasts. Linux uses FileManager1 selection when available, falling back to opening the containing folder on minimal desktops. Older frontends and remote/mobile transports omit the action. Share remains omitted; Open to the Side awaits the tiling-layout work.
  - **Mutations**: create / rename / move / copy / delete ride confined endpoints (below). Cut/copy state is a device-local browser clipboard, shared by same-origin Puddle windows and retained across project/filetree switches and reloads. Paste within its source filetree keeps using `/rename` for cut or `/copy` for copy, including against older daemons; filetree identity is the effective absolute directory, so two sessions sharing one worktree stay on that legacy path. Cross-filetree paste on the same daemon host is protocol 16.3's `/transfer`: the request identifies the source session/root independently from the URL-addressed destination; moves use a direct rename when possible and copy fully before deleting the source across filesystems. A newer UI positively feature-detects 16.3 before offering this path, so an old daemon never receives an unknown mutation. Copy auto-suffixes ` copy` on collision; moves reject collisions. Internal drag-to-move and paste both refuse moving a folder into its own subtree. Create and rename edit **inline** in the tree (no dialog, per HUMANS.md); delete is the one confirmation, since the host has no trash.
  - **Selection & keyboard**: ⌘/⇧-click multi-select over a flattened visible-row model; full roving arrow-key navigation (↑↓ move, →← expand/collapse/step, type-to-jump), plus `F2` rename (files: also a **second single click on the already-selected row within ~1.5 s**, Finder-style — deferred a beat so a double-click still pins instead (`lib/second-click.ts`); folders: **no click gesture at all** — the context menu's Rename… and `F2` are the whole story, because a folder's clicks belong to expand/collapse and every gesture tried fought that, the second-click timer firing mid-toggle and the double-click variant opening a rename box whenever a folder was flipped open and shut quickly — decision 2026-08-04), `⌘⌫` delete, `⌘C/X/V`, `⌥⌘C` / `⌥⇧⌘C` copy (relative) path. Every action **respects the multi-selection** when the clicked/grabbed row is in it — cut/copy/delete, drag-to-move (a JSON list payload with an "N items" drag chip), Download (one download per entry, sequential), and Copy (Relative) Path (one per line); a selection holding both a folder and its descendants is pruned to the folder before acting.
  - **Header utility bar** (files mode): Refresh · Collapse Folders, plus the pin and worktree-picker controls — creation (New File / New Folder) lives only in the context menus. At rest these are hidden and the shared navigator title — the current file-tree location's **absolute path** in Files, Search, and Changes — spans the full width (no hidden control reserves space — the pin stays shown while pinned to keep that state visible); on header hover/focus they surface as an overlay at the right edge, and the title, a marquee, eases leftwards to reveal any tail the overlay covers.
- **Editor tab identity is (kind, session, path[, root, sha])**, not path alone: a `file` editor, a worktree `diff`, and a `commit` file diff are distinct tabs even for the same path (labelled `api.ts` · `api.ts (diff)` · `api.ts @1a2b3c4`). And `src/api.ts` in two worktrees is two different files with independent dirty state — tabs suffix the branch when the same basename is open from more than one worktree (`api.ts — alice/fix-auth`); when those branch labels are themselves equal, the absolute worktree paths disambiguate them. Same-basename paths within one session show their relative paths, while two external files with the same root-relative path under different roots show their absolute paths, so physically different files in one pane never present indistinguishable labels. `file` and `diff` tabs share the one editable buffer for their `(session, path)`; `external` buffers additionally key on `root`; `commit` tabs are read-only.
- **Monaco** for file view/edit. Saving PUTs the full file; daemon writes to the worktree so running agents see the change immediately. Editor keybindings are registered in one place (`editor-keybindings.ts`): ⌘/Ctrl+S saves, **⌥Z** toggles line wrap (flipping the `editorWordWrap` client setting so every open editor follows and the choice persists); Monaco's stock multi-cursor / comment / find bindings are kept.
- **Tab view positions** remain independent in bounded browser-window memory, keyed by transport, profile/project layout, pane, tab and rooted target. Source, untitled, read-only, working/staged/history and conflict editors save Monaco scroll, cursor and folding state before disposing models. Returning to a tab restores it; an explicit source-navigation request takes precedence once, without repeating on later remounts. Markdown and HTML retain their own semantic scroll positions before publishing to linked/locked views; receivers still follow the current driver. Mobile text views retain both scroll axes, and shared mobile previews use the same restoration. Loading/zero-sized surfaces cannot replace valid saved positions. These positions survive tab/project switches within the window, not browser reloads, and add no daemon state or protocol fields.
- **Rendered-view find**: Monaco's **⌘F** (Apple) / **Ctrl+F** (elsewhere) entry point also opens a matching find widget in every rendered Markdown or HTML file view, including preview, linked, and locked modes. It highlights all rendered-text matches, scrolls the active match into view, wraps Enter / Shift+Enter and arrow navigation, and offers case, whole-word, and JavaScript-regex toggles; Escape closes it. Markdown uses non-mutating CSS Highlight ranges, so links and sanitised markup stay intact. Sandboxed HTML keeps `allow-same-origin` disabled: a credential-free injected bridge performs the same search inside the opaque-origin document and reports only match state to the parent. Each view caps simultaneous highlights at 1,000 and labels the count as a lower bound when capped.
- **Media viewer** for non-text files: a `file` tab whose path is an image, video, audio clip, or PDF renders an inline preview (`<img>`/`<video>`/`<audio>` or the owned PDF.js viewer) instead of Monaco, fetched from `GET /media` through the authed API. Image previews offer **Copy image** on right-click, copying full-size pixels to the clipboard as PNG (other formats copy their displayed frame); failures surface as a toast. Images/audio/video use an object URL (no token in an element `src`), revoked on close; PDF.js receives the fetched bytes directly, so the remote app needs no blob requests in `connect-src`. Unknown binaries keep the "Binary — use Download" fallback.
- **Compilation providers** (protocol 17.1; command settings 17.3) are daemon-host capabilities, not browser assumptions: the generic daemon registry advertises provider ids, source extensions, open-input extensions, the selected local executor, and eager support. The generic service owns target identity, on-demand/eager mode, status revisions, one-in-flight/one-dirty-run coalescing, dependency observation, artefact descriptors, and project/file/mode settings lookup; a provider owns tool discovery, entry-point resolution, command templates and validation, exact argument arrays, dependencies, managed output, and optional navigation. LaTeX is the first provider (`.tex` sources and `.tex`/`.bib`/`.sty`/`.cls`/`.bst` inputs); adding another compiled type must not add TeX branches to the generic service, tab strip, settings storage, or dialog. Discovery runs on the machine hosting `puddled` — including an SSH host — and searches its effective `PATH` plus bounded conventional TeX Live, MacTeX, TinyTeX, and MiKTeX locations. A Windows host completes tool names through PATHEXT, searches only the per-user and `%ProgramFiles%` default install folders beyond `Path` and the TeX variables (never the drive root, so TeX Live's `C:\texlive` is found through `Path`), and offers latexmk only when a Perl can run it (TeX Live's bundled one, or one on `Path`). MiKTeX's engines there run with `--disable-installer` (through latexmk's `-pdflatex`/`-xelatex`/`-lualatex` command options when latexmk runs them), so a missing package fails the build rather than opening MiKTeX's installation dialogue. LaTeX prefers `latexmk`, then Tectonic, then bounded direct `pdflatex`/`xelatex`/`lualatex` passes with bibliography helpers when present. `% !TEX root` and `% !TEX program` accept only confined relative roots and allow-listed engines. Built-in and customised commands are parsed into executable + argv and spawned without a shell, with shell escape disabled by the advertised defaults, a two-minute timeout, a 2 MiB captured-output ceiling, and process-group teardown on daemon stop.

  Dependency observation is shared across eager targets by exact path and parent
  directory, with reference-counted subscriptions and at most eight asynchronous
  stats in flight. Initial baselines complete before the initial build; unchanged
  dependencies retain their baseline across builds. Entry points remain watched
  even when a compiler’s dependency report omits them. Successful file PUTs
  compare content before writing; unchanged saves preserve timestamps and do not
  invalidate compilation. Changed saves directly invalidate eager sources using
  the saved file, including rooted saves
  and canonical-path aliases, without relying on OS events. Healthy directory
  watches trigger the existing 350 ms debounce; entry points also receive
  one-second signature verification, while other discovered dependencies retain
  ten-second verification for missed events/VM mounts. Unavailable or failed
  watches retain a 500 ms
  fallback scheduler, retry attachment every five seconds, and healthy handles
  renew every minute to recover removed directory inodes. Target generations
  discard late observations. Targets without client status/mode/run activity
  expire after fifteen minutes, checked each minute; filesystem changes do not
  extend their lifetime. Active builds and maintenance holds are not evicted.
  Mounted eager views retain a one-minute hidden-tab status heartbeat; visible
  status polling slows with the shared unfocused-window cadence. After suspension
  or daemon replacement, an observed return to idle revision zero re-registers
  eager mode and resets delivered result revisions. Pane moves and presentation
  callback changes do not revoke observation. Re-registering a live eager target
  retains its dependencies and does not launch another initial build.

  A stale-file save rejection holds queued eager runs which depend on that file.
  Further filesystem changes remain pending until the conflict is resolved;
  already-started compilation is not retroactively cancelled. The editor suspends
  eager registration for conflicted provider inputs in the same source tree,
  including after reconnect, and restores it only after resolution. Accepting a
  merge or keeping the buffer resolves the hold through the successful save;
  taking disk uses a checked identical PUT to acknowledge the selected version
  without rewriting it. Failed reads and a second stale save retain the conflict.

  LaTeX dependency paths reported through a canonical root are mapped back to
  the selected source tree, preserving observation through symlinked browse roots
  while excluding managed build outputs.

  **Command+Enter** compiles/runs the logically focused source file through the
  same save-before-run path as the play button. The binding is configurable in
  Settings → Hotkeys, works inside Monaco and source previews, and yields to
  terminal input. Generated artefacts and non-file tabs do not dispatch a run.

  A compilable source chip has minimal hover controls beside close: the play triangle performs one on-demand build; when the provider supports it, the lightning mark toggles eager observation, and the active mode is accent-coloured. Clicking either first activates the source so its dirty buffer can be saved. The selected source and every mounted dirty input buffer advertised by that provider in the same rooted file tree are saved before compilation; a conflict or failed save cancels the build. `compile_mode` persists in the ordinary editor-tab snapshot (absent means on-demand) and duplicate source tabs in the live layout are rewritten together. An eager tab registers with the daemon after restore/reconnect, receives one initial build, then compiles settled on-disk changes from Puddle, agents, formatters, or other local processes. Parent-directory `fs.watch` catches direct and atomic-replacement writes, asynchronous stat signatures provide a portable Linux/macOS/WSL safety net, 350 ms debounce coalesces bursts, and a change during a build produces exactly one follow-up run. Switching to on-demand or closing the last eager source view retires its watcher; daemon shutdown closes every watcher and compiler process. Modes are not Markdown/HTML preview modes and never enter linked/locked scroll following.

  **Code execution and notebooks** (protocol 24.3). Providers may advertise optional `action: "run"` (omission means compilation). The `code/` provider recipes cover Python (`python3`/`python`), JavaScript (`node`/`bun`), TypeScript (`tsx`/`bun`), C (`cc`/Clang/GCC/TinyCC/Intel), C++ (`c++`/Clang++/G++/Intel), Rust, Go, Ruby, Perl, R and Bash/Zsh. Discovery uses the daemon host's effective PATH and bounded conventional installation directories, cached for 30 seconds. A Windows host offers PowerShell (`.ps1`, `pwsh` else `powershell`, `-NoLogo -NoProfile -ExecutionPolicy Bypass -File`) in place of Bash/Zsh, completes names through PATHEXT, searches only per-user and `%ProgramFiles%` install folders beyond `Path` and the active venv (never the drive root or `%ProgramData%`), takes the numerically newest versioned install folder first, prefers `python`/`py` (an installed interpreter, else a Python App Execution Alias such as the Microsoft Store's, never the App Installer's redirector) and `gcc`/`clang`/`tcc`, names the managed binary `programme.exe`, and parses command templates with `\` literal and `"` quoting. Available providers expose the same play control and per-file command settings; only providers advertising eager support expose lightning or restore eager watchers. Code always runs explicitly. The source and open provider inputs are saved through the existing conflict checks first. Since protocol 25.0, every programming-language provider advertises `terminal: true`; its only run behaviour opens a fresh permanent terminal placement in the source's project and existing worktree. Each interpreter runs from the source file's directory with literal arguments and interactive PTY input; C/C++/Rust first compile to `{{binary}}` inside a fresh managed run directory, then execute that exact binary only after compiler success. Their custom command overrides the build step and must retain `{{binary}}`; interpreter overrides may add arguments or select another installed environment. No dependency installation or project-build inference occurs. Compiler output, errors and programme interaction appear directly in the terminal. Commands finish at an ordinary shell prompt, including after Ctrl+C; no two-minute execution limit applies. The launch wrapper quotes parsed arguments literally and only chains the provider's known build/run steps. The command is never persisted or replayed on resume or daemon restart. Rooted external files run from their own directory, while the terminal retains the ordinary worktree-relative restart location. LaTeX and notebook artefacts keep their preview flow.

  A terminal run response includes the new terminal placement and no preview artefact; service success confirms launch, while programme exit status appears in the PTY. Terminal runs use the ordinary session lifecycle, log bounds, attach/reconnect, port discovery and shutdown. Source-root-local `.puddle/code/<provider>/<source-hash>/runs/<id>` holds generated binaries and output; live terminal directories are retained until their terminal exits, alongside the five most recent completed runs. The captured-output programming-language runner is removed: there is no request flag or fallback to select it. Compiler and interpreter commands both run directly in the terminal, with compiled binaries executed there only after a successful build. This changed run contract requires daemon/frontend protocol 25.0; older clients and daemons must upgrade through the normal handshake. Text/notebook previews remain capped at the existing 5 MiB editor limit. Compilation remains local/SSH-only; the connector allowlist is unchanged.

  `.ipynb` files open in a notebook view with a two-state notebook/JSON source toggle. Version 4 notebook cells render Markdown/maths, code/raw text and saved stream/error/plain-text, HTML and PNG/JPEG/GIF output; HTML is sanitised and ordinary script output does not execute; widget MIME output uses the isolated renderer described below. Cells can be edited, added, deleted and reordered using the same Monaco JSON model, local drafts, save registry and stale-file reconciliation as the source editor. Edits preserve metadata, unknown notebook/cell/output fields and existing execution results. Cell sources use Puddle-themed Monaco models with viewport-based editor mounting, double-click Markdown editing, command/control-Enter rendering and Shift/Alt-Enter navigation. Unmounted or loading editors retain readable source and measured cell height; focused editors stay mounted. Cell layout fits the full source synchronously, including wrapping and font/pane-size changes; vertical wheel gestures scroll the notebook while horizontal gestures can scroll unwrapped code. Reopening restores the reading cell and its offset; live layout uses native scroll anchoring rather than repeatedly restoring a percentage of document height. Searchable cell labels change the nbformat kind or the code highlighting language; languages use VS Code's cell metadata without changing the selected kernel. A left gutter separates execution counts from language labels. Cell insertion, duplication, splitting, merging, reordering and deletion share the JSON buffer's undo history. Invalid JSON, unsupported notebook versions and more than 2,000 cells show a source-repair message. Mobile uses the same inert renderer without editing. With notebook packages available in the selected environment (or host `jupyter-nbconvert` for a registered kernel), the play button executes all cells with the notebook's selected installed kernel and opens a separate `<name>.executed.ipynb`; it never overwrites the original notebook. Since protocol 24.6, a daemon-owned Jupyter manager retains one kernel per canonical notebook path across runs, panes, browser reconnects and the compilation service's idle-target sweep. Different notebooks have independent kernels; only explicit Restart/Shut Down, kernel failure or daemon shutdown ends their state. Interrupt cancels the current execution while retaining its variables. Dead kernels require an explicit restart and no interrupted run is replayed. At most 32 notebook controllers may be live; capacity errors ask the user to shut one down instead of silently evicting a kernel. Startup, switching and shutdown are serialised, bounded discovery yields to the daemon event loop, and parent-pipe EOF cleans up kernels after an unexpected daemon exit. A Python bridge in the selected Python environment (or the nbconvert executable's environment) uses Jupyter's public kernel/client APIs, with private temporary connection files, bounded messages/output, and no shell. Standard `jupyter-nbconvert`, `jupyter nbconvert`, and `python -m nbconvert` commands retain execution-preprocessor options; commands must keep the notebook source, notebook output format, and managed output placeholders. The compilation endpoint retains this separate-result contract. Since protocol 25.2, the notebook editor instead submits bounded source snapshots to POST `/api/notebooks/execute`, observes POST `/execution`, and answers exact run/prompt requests through POST `/input`. Runs use the same canonical kernel and busy/lifecycle guards; code cells execute in document order and stop at the first failure or interruption. The bridge publishes throttled nbclient output snapshots, including display updates, with a 2 MiB output bound; requests contain at most 2,000 cells and 1 MiB of source inside a 2 MiB HTTP body. Latest results remain bounded by the existing kernel-entry capacity. Reconnect only observes; it never repeats execution. Input replies expire with their exact run/prompt. Prompts appear as plain monospace input lines inside the running cell’s output, expanding collapsed output and folded heading sections even before stdout arrives. Enter submits once per pending reply; each new prompt resets and focuses its input, passwords remain masked, and failed replies retain the value for an explicit retry. Accepted prompts and replies become standard stdout stream outputs in their cell, ordered with other results and retained through ordinary saving and reopening. Password replies use a fixed mask; rejected or unsubmitted values are never recorded. Traces share the output bound and clear-output/rerun behaviour. Ctrl+C interrupts when no input text is selected; native copying remains available. This uses Jupyter stdin messages, not a PTY or a terminal emulator. Widget MIME output takes precedence over its plain-text fallback; missing state or an older host shows a specific recovery message. Results merge by stable cell id into the shared draft, preserve newer source edits, and never recreate deleted/converted cells. Saved per-cell result revisions preserve deliberate output clearing on reopen. The header and open-tab play action share interactive execution; the overflow menu retains **Run to Executed Copy**. Cell controls offer Run Cell, Run Above (exclusive) and Run Cell and Below (inclusive); command/control-Enter executes the current code cell, Shift-Enter selects below, and Alt-Enter inserts below. Command/control-click on cell chrome runs that cell while Monaco retains its native navigation gesture. Missing kernels/packages surface Jupyter's error output. Creating a new empty `.ipynb` from the file tree or saving a blank untitled draft as one writes a version 4.5 notebook with empty cells and metadata. Existing file saves and non-empty new contents remain literal, including invalid JSON. Result tabs do not offer recursive execution.

  The notebook header contains **Code**, **Markdown**, **Run All**, **Clear All Outputs**, **Outline** and an overflow action for raw cells. Adding a cell reveals and focuses it; clearing output preserves source and metadata and participates in the normal editor save/undo flow. Outline entries reveal their cells without changing source. A host-kernel selector updates the notebook's kernelspec metadata and explicitly starts that kernel; changing selection starts fresh. Kernel controls show idle/busy/dead status and offer **Interrupt**, **Restart kernel** and **Shut down kernel**. They are feature-detected at 24.6 and absent from read-only mobile previews. There is no Generate action. On hosts below 25.2, header Run All retains the compilation path, input saving, command defaults, diagnostics and managed-result opening. On newer hosts, **Run to Executed Copy** retains that path, while interactive execution runs the current draft with the selected kernel. Since protocol 25.1, the picker also offers Python environments independently of registered kernels: `.venv`/`venv` beside the notebook and towards its source root, active environments, bounded conventional Conda/Mamba prefixes and their `envs` directories, Conda's environment registry, and PATH Python. A Windows host also lists the py launcher's registered interpreters (`py -0p`) and python.org's per-user installs, takes a venv's `Scripts\python.exe` or a Conda prefix's `python.exe`, skips the Microsoft Store's install redirector, never probes `%ProgramData%` or the drive root, and runs interpreters and kernels with UTF-8 standard streams, their Conda prefix on `Path` as activation would put it and the working-directory programme search restored. Users can enter an environment folder or executable, including `~` and paths relative to the notebook. Discovery is asynchronous, capped at 32 candidates with four concurrent probes, and package probes are cached for 30 seconds. Incomplete environments remain visible; selecting one keeps it stopped and offers **Install ipykernel**, **Install nbconvert**, or both. Only that explicit action invokes the selected interpreter's `-m pip install` with fixed missing package names, bounded time/output, and no shell; failure stays visible and never switches environments. Installation rechecks the displayed Python path against the current selection so another pane cannot redirect it. A private temporary kernelspec pins execution to the exact interpreter without registering or overwriting host kernelspecs. Selections last for the daemon lifetime per canonical notebook, survive shutdown/restart of that kernel, and keep host paths out of portable notebook metadata. Notebook controls remain available when no global nbconvert exists so users can select and prepare an environment. Kernel settings and execution remain local/SSH-only; the remote connector and profile-lease allowlists reject every `/api/notebooks` route.

  **Live notebook publication**: publish the initial cell states once, then serialise cells whose execution state, output or elapsed time may have changed. Shared display-ID and widget messages conservatively revisit all cells because nbclient can mutate earlier outputs. Keep the existing output batching, value deduplication, clear-output behaviour and batch cancellation.

  Notebook search uses the shared Find widget across cell sources, optionally including text outputs; replacement only changes source. Heading sections can be folded and run from the outline. Command-mode copy/cut/paste preserves cell content and metadata while minting new ids on paste; Monaco and prose selections retain their normal clipboard. Source/run metadata marks stale results without deleting them. Notebook Markdown shares authenticated image resolution and Mermaid rendering with ordinary Markdown, resolves raster attachments, and keeps sanitisation. Outputs offer copying, image downloads, collapse/expand and SVG/JSON fallbacks. Since 25.3, code editors request bounded kernel completion/inspection for an already idle kernel; typing never starts a kernel or executes a cell. Completion offsets count Unicode codepoints, and stale replies are discarded. Assistance clients use distinct routing identities from execution clients and are time-bounded.

  **Jupyter widgets** (protocol 25.4). Each canonical notebook kernel owns a separate Jupyter client with its own routing identity and a continuous IOPub subscriber. It retains widget comm state, nested model references and binary buffers across cell runs, and owns Output capture even while no cell executes. POST `/api/notebooks/widgets` returns either an initial/resynchronisation snapshot in Jupyter widget-state v2 format or events after a cursor. State is capped at 1,024 models and 4 MiB; the event history retains at most 256 events and 2 MiB. Overflow is explicit and does not silently replay callbacks. POST `/api/notebooks/widgets/comm` accepts only widget comm open/message/close operations under the exact current kernel generation; shutdown, restart, environment switching and failed channels invalidate old writes. These operations reuse the existing local/SSH authority and remain denied to remote profile leases and the connector. No Jupyter server, new public kernel socket, or browser credential is exposed. The official Jupyter HTML widget manager renders core controls, layout/style models, linked controls, Output widgets and binary traits inside an opaque-origin iframe. Widget labels, HTMLMath and Output Markdown/maths use the shared Puddle renderers. Core JavaScript, styles and fonts are bundled locally; compatible custom AMD widget modules load from jsDelivr using their declared npm module/version and standard `dist/index.js` entry point. Live views may load these extensions; opening a saved notebook requires an explicit extension-loading action. The frame receives only validated widget comms through a private MessagePort, never notebook execution APIs or frontend credentials. Its script policy is separate from the frontend and ordinary HTML outputs. Widget state and binary buffers merge into the standard notebook metadata through the shared draft/save path; a size warning preserves the live view if the notebook would exceed the editor save limit. Executed copies also contain widget metadata. Browser reconnect and event-history gaps rebuild the model graph without repeating actions; restart/shutdown invalidate old views. Saved state can render without starting a kernel, with an explicit disconnected label. Remote/mobile previews remain inert. Output capture includes stream/error/rich display output, deferred clearing, explicit output assignment and display-id updates between cell runs. This is a kernel frontend with widget support, not a Jupyter Server implementation or a host for arbitrary JupyterLab extensions; private module registries and Lab-only widget packages require additional integration. See `docs/reports/2026-10-25-jupyter-integration.md` for the audit and verified coverage.

  **Language defaults and per-file commands.** Protocol 17.3 exposes the provider's independent `on_demand` and `eager` command templates and accepts explicit overrides. A compilable file row or open source tab offers **Compilation Settings…**, a compact provider-named dialog with independent **When clicked** and **Upon file change** fields; the latter states honestly that enabling eager mode also performs one initial run. Settings → Editor exposes the same shared command form with a **Language** dropdown, including advertised languages whose tools are not installed. Protocol 24.4 adds profile-wide defaults keyed by `(profile, provider, mode)` in `compilation_defaults`; they need no open file or project. File fields start with their explicit override, then the inherited language default, then the currently discovered source-aware provider default. Language fields start with the saved default or discovered provider command. Only providers advertising eager support show **Upon file change**. Save stores changed fields, while **Use default** resets only that slot to its inherited default. Resetting a language default leaves file overrides intact; resetting a file override resumes inheritance. Untouched source-aware defaults retain provider-owned entry-point and engine selection. Overrides are durable SQLite rows keyed by `(profile, project, provider, file type, canonical absolute file path, mode)`: they follow neither a transient session nor a pane, never collide across same-relative-path roots, and work for rooted external files outside the worktree. A provider advertises the placeholders its templates accept. LaTeX exposes `{{source}}`, `{{output_dir}}`, and `{{job_name}}`, and requires the managed output placeholder so a custom command cannot move generated/intermediate files out of the source root's local `.puddle`. The setting changes what the corresponding play/lightning execution runs; it does not change a tab's current eager/on-demand mode. Clients below 17.3 simply omit the menu item; newer clients hide language defaults until the host advertises protocol 24.4. Both defaults and file overrides remain local/SSH-only, outside the remote connector allowlist.

  Every LaTeX run and output stays below the selected source root's local `.puddle/latex/<document-hash>/`: a fresh `runs/<id>` holds intermediate output, while only a successful run promotes the PDF, SyncTeX index, log, and manifest to a stable current file root. No LaTeX artefact is written to the daemon's global `PUDDLE_HOME` or beside authored source files. A failed build leaves the last good PDF intact. The daemon retains bounded compiler output and normalises standard `file:line` plus classic TeX `! …` / `l.N` failures into rooted diagnostics. Manual and eager failures display an expandable compiler-output notification; diagnostics mark the corresponding Monaco lines, including included TeX files, and a later successful build clears that source's markers. Success invalidates that PDF's media bytes and opens it as an ordinary permanent `external` file tab in the invoked source pane. Eager delivery deduplicates by the successful result's own revision, not the status revision: running and failed statuses retain the previous result, so observing a new attempt must neither reload old bytes nor suppress the refresh when that attempt succeeds. A newly observed successful result is still delivered if a later run has already started. The whole live layout is checked first: an already-open rooted PDF is refreshed and focused rather than duplicated. Eager success performs the same refresh/deduplication but opens a missing PDF in the source pane's background without changing active pane, tab, or focus. The tab carries optional `generated_by` metadata across layout restore; all PDF tabs lazily load the locally bundled PDF.js viewer and worker, with inverse source navigation enabled only for generated LaTeX output.

  PDF pages expose a transparent PDF.js text layer over the rendered canvas, allowing native text selection and copying within and across pages. Text geometry follows zoom, pane resizing, page rotation and PDF user units independently of the canvas pixel budget; zoom reuses the text nodes, while refreshed documents discard the old text layer. Text extraction remains deferred until a page nears the scrollport, and a text-layer failure leaves the rendered page visible. Image-only PDFs require an existing text layer to support copying; the preview does not perform OCR.

  The PDF viewer starts fitted to the pane width and offers a minimal − / percentage / + overlay from 50–300% of that fit; the percentage resets to fit width and the buttons use deliberate stops. Trackpad and two-touch pinch gestures scale fractionally within the same bounds and keep the page point under the pointer or touch midpoint anchored after React commits the new page geometry, including on later pages with unequal sizes and fixed gaps, while ordinary two-axis scrolling remains unchanged. Larger pages scroll horizontally, and a bounded canvas-pixel budget prevents HiDPI zoom from allocating unbounded memory. Command/Ctrl-clicking a generated PDF page, including its selectable text, converts its displayed page point to 72-dpi PDF coordinates at every zoom level and calls inverse SyncTeX. The daemon accepts only a PDF matching its own managed manifest and SyncTeX index, invokes the discovered `synctex` binary without a shell, canonicalises the first result, and rejects a source outside the original Puddle file root. The web globally reuses or opens that ordinary rooted source tab, moves Monaco to the returned one-based line/optional column, and focuses it. Inverse search may land in an included TeX file rather than the main document. A normal PDF never acquires source-navigation behaviour. Each PDF tab retains vertical/horizontal scroll progress and zoom in bounded browser-window memory, scoped by transport, profile/project layout, pane and rooted file identity. Tab/project switches and refreshed PDF bytes restore that state after all page dimensions are available; loading placeholders and hidden zero-sized panes cannot overwrite it. Reloading the browser starts fresh; no viewport state travels through the daemon protocol.

- **Tab sizing** follows content across every kind: the shared 7.2rem floor leaves room for Resume, Archive and Close alongside a clickable title, while `max-w-52` caps long labels. Controls overlay the title without changing the chip's width on hover. A file label's marquee padding is cancelled out of its intrinsic width by an equal negative margin, but remains inside its measured scroll width so the revealed tail still clears the overlaid controls.
- **Markdown/HTML preview**: a `file` or rooted `external` tab whose path is markdown (`.md`/`.markdown`/`.mdown`) or HTML (`.html`/`.htm`) grows a **four-mode view toggle on its tab chip**, cycling **source → preview → linked → locked → source**. The current-mode glyph is file-code, eye, chain, or lock respectively; its tooltip names the next mode. The toggle and close × remain hover overlays that reserve no resting width and never resize neighbouring chips; the filename keeps its constant-speed marquee and the dirty dot stays in flow. The tab tooltip opens downwards and shows the full name, then the owning project/branch and agent/account where those identities apply; a terminal tab instead shows the terminal glyph and `terminal` type. The left navigator's worktree-choice dropdown uses this same stacked session presentation instead of flattening branch and name onto one line. The optional `view` persists in `ui_state.layout_tree` (`linked` since protocol 15.0, `locked` since 16.0); source/preview rewrite one tab in place and in that pane only.

  **Following modes.** `linked` and `locked` are distinct stable slots whose `(session, path[, root])` retargets to the most recently active renderable `file`/`external` tab in the live layout scope. Activations include chip and pane-body focus, navigator opens, drops, and the neighbour exposed by a close; neither following slot retargets from another follower. All following slots retarget together while preserving their own mode. Their constant `linked`/`locked` keys do not include the target, so retargeting moves no leaf pointers or React keys and does not dirty `layoutSignature`; one pane can hold one of each beside the ordinary target file. Entering, leaving, or crossing following modes remaps `activeKey`/`previewKey`, dissolving into an existing owner on collision. A follower in the ephemeral preview position is protected from replacement. Scope is project-local under `projectBasedLayout` and profile-wide otherwise; without an eligible driver followers keep their last target. Both read the target's shared buffer, including unsaved source edits, and live-poll clean buffers for agent-written disk changes.

  **Locked scroll following** (source-aware since 2026-08-27) aligns by a semantic, one-based source-line coordinate rather than treating unlike documents as equal-height scrollbars. The active renderable source, ordinary preview, or locked preview with transient **scroll ownership** is the sole driver; linked views never publish. Scroll ownership normally follows logical pane activation, but a wheel/trackpad gesture over another eligible surface transfers only scroll ownership — it does **not** focus that pane, change the sidebar binding, or redirect the next opened tab. Monaco derives a fractional source line from its public, wrap-aware line-top geometry; Markdown measures the live geometry of the block elements annotated from markdown-it token maps; authored HTML elements carry parse5 source locations into the sandbox, whose bridge measures them after authored CSS/scripts/layout. Each receiver piecewise-interpolates that source line through its OWN current geometry, so wrapped prose, tall media, headings, lists, fonts, and iframe reflow stay aligned. A clamped scroll ratio travels beside the line as the exact beginning/end signal and the fallback for a missing or script-invalidated map. Publications remain animation-frame-coalesced; receiving surfaces reapply after content, viewport, resize, or HTML mutation reflow and never feed back. Focusing a receiving source or locked surface promotes it to the driver before user scrolling. Positions and scroll ownership are transient, target-qualified browser state: a retarget subscribes before applying, an unseen target waits for its own driver, and a rooted external file never shares a position with a same-path worktree file. Reload starts empty and multiple browser windows never cross-talk.

  **Preview → source navigation.** Ctrl/⌘-clicking rendered content in a `linked` or `locked` Markdown/HTML preview inverse-interpolates the clicked rendered height to a source line, focuses the ordinary tab that most recently drove that follower, switches that tab from an ordinary preview to source when necessary, and moves Monaco's caret there. If that ordinary tab has since closed, it is recreated in its associated pane. The association is transient and root-aware: an external file returns to the same `(session, path, root)`, never a same-relative-path worktree file. An actual Markdown/HTML anchor keeps its existing link behaviour instead of being mistaken for a source reveal.

  **Rendering and security.** Desktop rendered modes use `useEditorBuffer` passively (one shared model and saver, no duplicate drafts/announcements) and follow the editor font size. The text renderers are independent of Monaco and reused by mobile remote Files with its fetched, read-only text. Markdown is `markdown-it` GFM with task lists, one- or two-tilde strikethrough, GitHub-style bracket-reference footnotes and `NOTE`/`TIP`/`IMPORTANT`/`WARNING`/`CAUTION` alerts, plus `==highlights==`; it is sanitised through DOMPurify, renders inline, resolves images — both ordinary `src` and responsive/theme-aware `srcset` candidates — through authenticated media fetches/object URLs, and opens worktree links on ctrl/⌘-click. Footnote reference/back-reference navigation stays scoped to its own mounted preview, so duplicate note ids across panes cannot jump between documents. A ` ```mermaid ` fence lazy-loads Mermaid and replaces its escaped source placeholder with a token-themed SVG; render jobs are serialised around Mermaid's global state, rerun on theme changes, keep strict security with diagram-side theme/security overrides disabled, and leave the source plus a concise error when parsing fails. HTML stays in an iframe sandboxed as `allow-scripts` **without** `allow-same-origin`; parse5's source-location pass adds inert line attributes before the existing DOM/asset pass, and assets, including image `srcset` candidates, are baked into `srcdoc` as data URIs (20 MiB each; nested stylesheet/script imports are not chased). Locked HTML keeps that boundary: a generated per-mount UUID bridge reports/applies only finite ratios and source lines through `postMessage`, the parent accepts only the exact iframe window/kind/channel, and neither the daemon token nor any authenticated capability enters the document. Internal load/`ResizeObserver`/`MutationObserver` reports reapply the latest locked position after delayed or script-driven reflow; a document that removes/corrupts its own inert anchors falls back to ratio alignment.
  - **LaTeX** in both views: `$…$` and `\(…\)` inline, `$$…$$`, `\[…\]` and ` ```math ` fences as display, typeset by **KaTeX**. KaTeX rather than MathJax because it is synchronous and layout-free — a preview re-renders on every keystroke of the shared model, and, decisively, the HTML document's maths is typeset **here, in the parent, before serialisation**: a null-origin iframe can never be handed a typesetter that reaches back. `$…$` follows pandoc's rules (no whitespace just inside the delimiters, no digit straight after the closing `$`), so prose currency — `$5 or $10`, `$5-$7` — stays prose; maths inside code spans, fences, or `<pre>`/`<code>` is never touched, and an HTML document that ships its own MathJax/KaTeX is left to it. Macros (`\gdef`, `\newcommand`) persist across one document, never between documents. Output is KaTeX **HTML wrapped in `role="math"` labelled with the TeX source**, not MathML: DOMPurify strikes `<semantics>`/`<annotation>` out by design, and the sanitiser guarding the origin that holds the daemon token is not worth widening for it. `trust` is off, so `\href`/`\includegraphics` in a worktree document cannot mint a URL (the HTML preview has no sanitiser at all), and a malformed expression renders in place, in `--danger`, with the parse error as its tooltip. The iframe gets the KaTeX stylesheet with its **woff2 faces baked in as data URIs** — a cross-origin font would need CORS the null origin will never get — loaded on demand, so only a document that actually holds maths pays the ~400 KB.

- **Navigators keep what they are showing while they re-bind** (decision 2026-08-04): the sidebar's worktree queries (tree, git status, uncommitted diff, log) hold their previous answer until the next one lands, and Changes/Search remount on the bound **worktree path**, not the session id — so switching between sessions that share a worktree, which is the default arrangement, changes nothing on screen instead of dropping every panel to "Loading…" and rebuilding it. A genuinely different directory still remounts them (an honest reload beats briefly showing another repository's history as if it were this one's).
- **Changes navigator** (repository-aware source control + history, protocol 15.3): two stacked panels over the visible directory, the **border between them draggable** (the source-control list is sized, History takes the rest; per-browser `localStorage`, capped against the sidebar height, `components/resizable-height.tsx`). The top lists one collapsible panel per repository, with the deepest repository owning the visible directory first, then ignored nested repositories and initialised or uninitialised recursive submodules; extra breathing room and a static divider separate adjacent repositories. Each repository name and muted relative worktree path form one continuous mixed-style line and hover marquee, so the full, stronger repository name gets the width first and the path follows it instead of competing in a second clipping region. The branch/detached state, upstream, and ahead/behind information then use their own full-width status line. Disclosure chevrons sit in the left gutter; gold change-group headings, directory chevrons, and file-status letters share the commit control's left inset, making the hierarchy's two levels explicit. An initialised panel shows a commit-message field (⌘/Ctrl+Enter), followed by compact square Fetch, Pull, and Push or Publish Branch actions beside a Commit button that fills the remaining row, and `Merge Changes`, `Staged Changes`, and `Changes` groups with per-file/group Stage or Unstage controls. Those groups default to compact directory trees and share a per-repository flat-list toggle; every directory row stages or unstages all displayed descendants (both literal paths of a rename included), while the group action still covers everything. Clipped repository headings, branch/upstream/status lines, and changed paths use the same constant-speed hover marquee as History rows. Commits consume the index only; with an empty index the UI asks before sending one lock-scoped stage-all-and-commit operation. Failure keeps the message, success clears it. Uninitialised submodules are disabled; a submodule commit leaves its parent's changed gitlink for a separate commit. The bottom remains the interactive commit graph, bound to the last-selected repository. Graph lanes continue through each row independently of parent connectors, including when a merge joins an existing lane; expanded file rows carry the outgoing lanes straight through. A client connected to a pre-15.3 daemon feature-detects the minor and retains the former read-only uncommitted list.
  - **Diff tab** (opened from source control): staged files show a read-only HEAD→index Monaco diff; unstaged files show index→working tree, with the modified side bound to the same shared model as that file's editor tab so edits and ⌘S use the conflict-safe save path. Added and deleted files select the meaningful single side. The session-vs-base diff mode remains unchanged.
    **Dirty-diff lifetime.** Ordinary-editor hidden diff controllers and their peek widgets detach during layout-effect cleanup, before passive shared-buffer disposal. Responsive workspace remounts must not dispose a model while a diff widget still owns it; the standalone preview browser check exercises repeated wide/narrow transitions.

- **Ordinary-editor dirty diff** (protocol 15.3): every editable text model is compared with the file at the deepest owning repository's current `HEAD`. A symlinked editor follows its resolved target for this lookup, matching the file route: Git's blob for the link itself contains only the target path and is not a content baseline; a target outside any discovered repository shows no gutter. A tiny hidden Monaco `DiffEditor` supplies `onDidUpdateDiff`/`getLineChanges`; no Monaco internals and no second diff implementation are used. The visible editor owns one decoration collection: green line-decoration bars for additions, blue bars for paired replacement lines (surplus inserted lines stay green), and red triangles immediately above deletion points, including beginning/end-of-file placements and surplus deletions. The line-decoration lane reserves width without enabling glyph margin; its markers sit four pixels after the line-number area (twice the original breathing room) while the lane keeps its width, so source text does not move. Clicking any marker inserts one read-only, unified **inline hunk viewer** through Monaco's public view-zone and standalone-diff APIs, sharing the same HEAD/live models and collapsing unchanged context; another marker replaces it, the × or a second click closes it, and removing the hunk by editing closes it automatically. It is informational only — no hunk stage/revert actions. Because the live model is the modified side, typing, undo/redo, and disk reloads update both marker and open peek immediately; baseline polling and Git-mutation invalidation cover commits, pulls, branch movement, and status refreshes. Untracked and unborn-repository text is wholly added; ignored, outside-Git, binary, and over-limit files show nothing. Both diff controllers, the HEAD model, listeners, view zone, and decorations are disposed with the source editor. Full diff tabs remain the review surface.
- **Search navigator**: filename + content search over the bound worktree in one query (Obsidian-style) — a "Files" section (path matches, subsequence-ranked) and a "Contents" section (per-file line matches from `git grep`, match-highlighted), with case / whole-word / regex toggles (regex is PCRE, matching the client's JS-regex highlighter). Untracked-not-ignored files are included, mirroring the explorer. Clicking a filename (a path match or a Contents file heading) opens the file and switches to Files, expanding its ancestors, selecting it and scrolling it into view. Clicking a per-line content match opens it at that line while keeping Search visible; its tree reveal waits until Files is shown. The query is debounced; results are capped server-side with a "showing the first results" note when truncated.
- **Worktrees navigator**: a repo-wide manager (not bound to the pin) over `GET /api/repos/:id/worktrees`, which returns every git worktree grouped by branch plus the local branches that have **no** worktree (`orphan_branches`). Each worktree is tagged with its state — the **clone** (primary), **uncommitted** (dirty), and a **running** session count. Two destructive actions, both guarded by the daemon and mirrored in the UI (disabled control + tooltip):
  - **Prune a worktree** (`DELETE /api/repos/:id/worktrees?path=`) removes its directory — the branch is always kept, so there is no data-loss prompt. Refused for the clone (`worktree_primary`), a dirty worktree (`worktree_dirty`), or one a live session is using (`worktree_busy`). A Windows daemon also refuses, with `worktree_busy` and `details.cause: 'open_handle'` (28.59), a worktree another programme holds open (an editor, a terminal or dev server whose directory is inside it): it proves the tree can go by renaming it aside and back before git deletes anything, so the worktree is left registered and intact.
  - **Delete an orphaned branch** (`DELETE /api/repos/:id/branches?name=&confirm=`) — only branches with no worktree (`branch_in_use` otherwise; a branch with a worktree must be pruned first, and git won't delete a checked-out branch anyway). A **local-only** branch (commits on no remote) needs `confirm` (`branch_unpushed`), since deleting it discards those commits — the confirm dialog warns.
- **File transfer** (client ⇄ worktree): dragging files — or whole folders — from the OS onto the file explorer uploads them into the hovered folder of the bound worktree (`POST /upload`; multiple entries per drop, path-contained to the worktree, size-capped). A dropped folder is walked in the browser (`webkitGetAsEntry`) and each descendant travels as a multipart file named with its relative path, which the daemon rebuilds — empty directories are skipped; on a pre-9.2 daemon (which would flatten the paths) folders are rejected with a toast, feature-detected via `GET /api/version`. Pasting copied files into the explorer uploads the same way, targeting the focused folder (or a focused file's parent); a clipboard image such as a screenshot is named `Screenshot YYYY-MM-DD at HH.MM.SS.mmm.png` from the client's local paste time, with a numbered suffix when one paste contains several images, while non-image files retain their real names. Native clipboard files win over the explorer's persistent cut/copy clipboard for that paste gesture. Every explorer context menu offers **Download** (`GET /download` — a single file streams as-is, a folder arrives as a zip built on the host; a multi-selection downloads each entry in turn) alongside the file operations above. Remote→local drag-out is not portable across browsers (Chromium-only `DownloadURL`), so the download action is the v1 mechanism; drag-out can be layered on later as a progressive nicety. Everything rides the normal authenticated API through the tunnel, so local and SSH modes behave identically.
- **Commit tab** (opened from the Changes graph): the `sha^ → sha` diff of one file, read-only. Unlike the diff tab it never touches the shared editor buffer — both sides are private Monaco models created and disposed with the tab, and the root commit's files render as `added` rather than fetching a nonexistent parent. Covers "tap into the worktree and see git histories."

## 9. Ports

- **Detection**: listening ports owned by the session's process tree — `ss -tlnp` on Linux, `lsof -iTCP -sTCP:LISTEN` on macOS (the daemon picks per platform).
- **Local mode**: ports are directly reachable; the table shows plain `http://localhost:<port>` links, no forwarding needed.
- **SSH mode, tier 1 (Phase 5)**: the table shows a copyable `ssh -L <port>:127.0.0.1:<port> user@host` command per port.
- **SSH mode, tier 2 (live, Phase 5)**: `/proxy/:sid/:port/` streams HTTP and WebSockets through the tunnel, gated by the detected ports of that placement and protocol-18 authority (§2). Links use the trusted `/forward/:sid/:port` landing page, then the isolated `127.0.0.1` application origin. Request paths retain their original encoding, `Host` becomes `127.0.0.1:<port>`, and hop-by-hop headers plus all Puddle credentials are stripped. Application Authorization headers, other cookies, response headers and query parameters pass through. Unknown ports trigger one immediate rescan before rejection; connection/first-byte failures return 502, while application responses retain their own status. **UI**: a session's ports render as a slim strip IN FLOW at the bottom of ITS OWN pane — below the terminal, which shrinks to make room; deliberately not an overlay, so nothing ever sits over the terminal (the old placement at the bottom of the whole workspace read as global and detached from its session; the pane's Resume button IS a small bottom-right overlay, being transient). Captured environment names share this metadata area; its top and bottom breathing room are equal, and when both rows appear their gap is exactly that same single spacing unit. Shown by whichever pane's active tab is that session's terminal; the strip polls `GET .../ports` every 5s per SHOWN live session — no manual refresh, the interval is the refresh. Each port is a chip offering the access paths that fit the window's mode (the CLI's `?host=` boot param is the signal): the localhost link in local mode, the proxy link in SSH mode, and a copyable `ssh -L` always.

Applications share the separate `127.0.0.1` origin and are not isolated from each other; none shares the frontend's `localhost` localStorage. Absolute paths escaping a proxy prefix are recovered only from a same-application-origin Referer, using a 307 redirect into that target's prefix. The frontend origin never serves application content. WebSocket handshakes and apps using `Referrer-Policy: no-referrer` cannot use Referer recovery; the explicit proxy path or copied `ssh -L` command remains available. Missing static assets with file extensions return 404 instead of the SPA index.

Each env/ports value list is one non-wrapping line. When it exceeds the pane width, only the values scroll horizontally, with the scrollbar hidden and the `env`/`ports` label fixed.

## 10. `puddle` CLI (client)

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
See [usage](docs/puddlang.md).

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

The UI server picks `7433` by default and auto-picks the next free port when it is taken (e.g. a second `puddle launch` to a different host); the chosen origin is printed and opened. Whether one CLI process can multiplex several hosts behind a single origin is an open question (§15) — v1 is one CLI process, one host, one origin.

### Remote connector commands

`puddle remote enable --profile <profile-id> [user@host] --service <https-origin> --app-origin <https-origin>` reads a five-minute registration code from hidden stdin, stores host-only routing state and installs the connector under systemd/launchd. Existing registration can be re-enabled without origins. `--foreground` selects an operator-managed persistent supervisor; `remote run` supervises all profile registrations without backgrounding. `remote status|pair|devices|disable --profile <profile-id> [user@host]` and `remote approve|revoke <id> --profile <profile-id> [user@host]` use private host IPC (offline status/disable/revoke remain available). Pair prints an invitation only to the explicit foreground caller. `remote reset --profile <profile-id> [user@host]` is local/SSH-only: disable, revoke the selected profile’s browsers and rotate its identity before fresh pairing. No remote key reset or silent recovery enrolment exists.

The daemon tarball includes `puddle-connector` and `daemon/connector.mjs`, sharing its pinned Node/native runtime. Upgrading restarts an existing supervised connector; removing the daemon persists remote disable and removes both supervisors. Self-hosted service and static app images, ingress configuration and operator environment examples live in `deploy/remote`; no machine execution state is mounted into those services. Runtime images explicitly make package metadata, configuration and public assets readable by their unprivileged users, independently of checkout permissions; deployment secrets remain excluded from the build context. The application serves port 8080 and removes Caddy's unused privileged-port file capability so it can start with all capabilities dropped. The service image creates `/data` at mode `0700`, owned by UID 10001; fresh Docker volumes inherit this metadata. CI validates the Compose configuration using a temporary mode-0600 copy of the example environment file, removed after validation, then verifies database startup with a fresh volume, restart with retained state, and static assets under the production container restrictions. The static application image installs only the web package and its dependencies; production builds use `vite.build.config.ts`, while the default `vite.config.ts` adds the CLI-backed authenticated development gateway. See [deployment](docs/mobile-access.md).

### Distribution and bootstrap

**Selective component releases (application 26.2).** Release tags remain one
version sequence; frontend (CLI/web/desktop) publishes at every tag, while daemon
and runtime may retain their most recent published versions. The committed
`release-manifest.json` uses format 2 and names the tag and the three component
versions with `frontend` as the client component. Releases publish this canonical
manifest as `release-manifest-v2.json` alongside a generated format 1
`release-manifest.json` compatibility asset, so deployed clients can still discover
upgrades. Current readers prefer an advertised v2 asset and normalize archived
format 1 manifests. New host archives embed both manifests so older installers can still validate them.
References cannot point forward; asset locations derive from those versions and
the trusted repository. Host executables continue to share an archive
when either host component publishes; its embedded manifest prevents selection of
an unpublished component. A frontend-only tag omits host archives entirely.
The manifest does not bypass protocol, checksum, admission or exact update approval.

`node scripts/plan-release.mjs --version X.Y.Z --base vA.B.C --components auto`
prepares the manifest before tagging. Automatic selection compares each host
component with its own last published tag using shipped bundle import closures,
with conservative shared dependency/build/helper handling. Version-only package
bumps and documentation do not require host publication. `--components all` or an
explicit comma-separated list overrides selection; frontend is always included.
`--dry-run` prints the plan without changing it. Review and commit the manifest
with the release version/changelog. CI requires an exact version match and skips
host archive jobs' build/continuity/ABI steps when neither host component publishes.
Packaged continuity installs the manifest's published runtime before its daemon,
fetching retained component versions through the checksum-verifying installer
from the workflow repository (`PUDDLE_REPO` for local acceptance). It verifies
owner continuity and independent selector repairs with those actual versions.

The first manifest-aware release publishes all components. New readers accept
legacy releases without a manifest; an advertised manifest that fails validation
or retrieval is an error, never permission to fall back. Later selective releases
require clients to have crossed that transition. Existing installed owners keep
running; release-number skew alone never triggers replacement. Old strict catalogue
readers receive only the old shape; new fields require explicit opt-in and protocol
26.2 support. A legacy unified offer is suppressed on new hosts when components
have diverged. Explicit `daemon@X` or `runtime@X` requests fail if that component
was not published at X. Versionless discovery resolves each component separately,
not the global tag. Build-time pins come from the manifest, including offline
bootstrap defaults. Fresh network daemon bootstrap installs its accompanying
published runtime first when necessary, without replacing an existing runtime pin.
The embedded shell installer also reads bounded per-component version pointers;
legacy pointer absence retains the old all-components interpretation. Direct
bootstrap of a selective daemon without its required runtime refuses safely and
directs the caller to use an updated frontend.

- **CI triggers**: `.github/workflows/ci.yml` runs only when a release tag (`v*`) or explicit CI tag (`ci` or `ci/**`, for example `ci/check-name`) is pushed. Ordinary branch pushes and pull requests do not start CI. CI tags check the tagged commit without publishing; the release workflow continues to run only for `v*` tags. CI and release publication remain independent: failed CI does not block publishing when the release packaging jobs pass.
- **CI dependency installation**: CI and release jobs use `scripts/install-ci.mjs` for frozen-lockfile installs. It checks and selects the headers bundled with the running Node installation, so a failed native-addon prebuild download can fall back to compilation without downloading Node headers again. The override applies only to dependency installation; Electron packaging retains its own header selection and Linux releases retain their compiler and ABI settings.
- **npm publishing**: the `npm-publish` job in `.github/workflows/release.yml` publishes `@puddle-code/cli` after the GitHub release succeeds. It uses GitHub OIDC trusted publishing with job-scoped `id-token: write`, npm 11.21.0 (Node 22's bundled npm 10 lacks this support), public access and provenance; no `NPM_TOKEN` secret is consumed. In the npm package settings, add a GitHub trusted publisher whose owner and repository exactly match `packages/cli/package.json`'s `repository.url`, whose workflow filename is `release.yml`, whose environment is empty, and whose allowed actions include direct `npm publish`. Registering provenance alone does not grant publishing access. Configure the publisher before the next release; see [npm's trusted publishing instructions](https://docs.npmjs.com/trusted-publishers/).
- **npm recovery**: after correcting npm settings, retry only the failed npm job from a release that already contains the trusted-publishing workflow. Rerunning an older Actions run still uses its old workflow, including `NPM_TOKEN` authentication; workflow changes require a new release tag to take effect. Keep the checkout on the triggering tag, and require the CLI package version to match that tag before building. npm derives provenance source metadata from the triggering workflow ref and SHA, so a manual run on `main` must not silently check out and publish a different old tag. Existing npm versions are immutable; never move an existing release tag to repair its workflow.
- **Release artefact**: self-contained per-platform tarballs (`puddled-v<X.Y.Z>-<os>-<arch>.tar.gz`; currently linux-x64, linux-arm64, and darwin-arm64 — darwin-x64 is unpublished while GitHub's Intel runners queue too slowly to block releases on) published on GitHub Releases with a checksums file. Each contains a pinned Node runtime, the bundled daemon, prebuilt `node-pty` binaries, and plain `VERSION`/`PROTOCOL` metadata — no Node, npm, or compiler is assumed on the host; only libc and `git`, and `puddle --version` can inventory an offline daemon without starting it. Linux native modules are source-built inside a glibc 2.28 container (RHEL/Rocky 8 floor), rather than inheriting the hosted runner's newer ABI; node-gyp uses Rocky's Python 3.11 and GCC Toolset 14 for current Python/C++ syntax, with the toolset runtime linked statically. The release workflow inspects every staged `.node` file and rejects a glibc requirement above 2.28 or a dynamic GCC Toolset runtime before publishing. The web UI assets ship inside both CLI distributions (the command is `puddle`), so `puddle upgrade cli` refreshes the UI on the client through its original installation channel, touching no host.
- **Windows development host archive** (stage 4, not yet published): `scripts/build-tarball.mjs` on a Windows machine writes `puddled-v<X.Y.Z>-win32-<arch>.zip` with System32's `tar.exe` and a `<zip>.sha256`. The tree is the POSIX one without sh launchers and without `daemon/install.sh`, with `bin\node.exe`, `bin\puddle-conpty.exe` (the ConPTY helper), `bin\puddle-hidden.exe` (a GUI-subsystem launcher that starts its programme with a console that has no window, passes its command line on verbatim and relays its status, so the logon task and WMI can start the supervisor without a window) and `daemon\windows-supervisor.mjs`, plus node-pty's win32 prebuilds without debug symbols. `scripts/lib/host-archive/layout.mjs` plans each platform's layout and the build checks its stage against it, every PE file's machine against the architecture, the zip's listing against the stage and the checksum. Its runtime is the pinned Node from the build cache, the build machine's own `node.exe` when that is the pinned version, or the pinned download; `--development-node <node.exe>` instead ships a named runtime of the native modules' ABI, and a `--development-node` without a path is refused rather than read as absent. Only a checksum-verified pinned download (fresh or cached) is release grade: for a named runtime or the build machine's own `node.exe`, whose bytes are not checked against `SHASUMS256.txt`, the build output names the source and marks the archive as never to be published. Signing, arm64 and the release matrix are not built yet.
- **Install location**: entirely under the home directory, never sudo: fresh immutable generations at `~/.puddle/bin/versions/<release>~<generation>/`, selected by `~/.puddle/bin/current`. The embedded installer reuses the standalone CLI installer's lock, staging and atomic symlink replacement pattern. Healthy selected or legacy fixed-version trees can be reused; failed validation and `--force` stage a fresh generation, preserving all published files. Failed staging leaves the selection intact. Old generations remain until reference-aware collection is implemented. A killed installer leaves a fail-closed lock for explicit recovery. Version discovery reads `VERSION` without executing a service. The production backend still interrupts/resumes sessions when its daemon restarts; the persistent-runtime coordinator, coordinated multi-component activation and migration-aware rollback remain under development. Removal follows the component/data confirmations above.
- **Standalone CLI distribution**: `puddle-cli-v<X.Y.Z>-<os>-<arch>.tar.gz` ships on the same release matrix as the daemon (linux-x64, linux-arm64, darwin-arm64). `scripts/build-cli-tarball.mjs` packages the existing CLI bundle, web assets, both embedded installers and host-control helper with the pinned runtime shared through `scripts/lib/node-runtime.mjs`. It needs no installed Node/npm; npm remains an optional channel. `scripts/install-cli.sh` verifies downloaded archives against release SHA256SUMS, smoke-tests the bundle before activation, and installs without sudo under `${XDG_DATA_HOME:-~/.local/share}/puddle/cli` (override `PUDDLE_CLI_HOME` or `--prefix`), with a wrapper in `~/.local/bin` (override `--bin-dir`). It prints PATH guidance and refuses to replace unrelated launchers. Installation metadata identifies the actual running script/runtime; extracted but unmanaged archives cannot accidentally upgrade/remove a separate npm installation. Installs are serialised by an installation lock and activate a fresh immutable tree through an atomic `current` symlink replacement. Old trees remain so running frontends retain their assets, including same-version reinstalls; removal deletes the standalone tree after confirmation. `--version` pins upgrades/downgrades; local `--tarball` plus optional `--sums` supports offline tests (omitting local checksums emits a warning). CI exercises installation, inventory/help, explicit/latest upgrades, failure preservation and removal with neither Node nor npm on PATH. Its isolated PATH includes required system utilities (including gzip for GNU tar), invoked through wrappers at their original paths so macOS can locate its versioned Perl scripts.
- **Public installer**: the trusted app image and new GitHub releases publish only `/install.sh`, rendered from `scripts/install-cli.sh`, to install the CLI. Users install daemon and desktop components through `puddle install daemon [user@host]` and `puddle install desktop`; first local/SSH connections still bootstrap missing daemons automatically using the embedded `scripts/install.sh` and GitHub daemon archives. The internal daemon script is never published as an installer asset. `/install-cli.sh` and `/install-daemon.sh` are removed, and staging prunes old copies. Installer URLs never use the SPA HTML fallback; removed/missing URLs return 404. The public script uses `text/plain` and `Cache-Control: no-store`. `scripts/stage-installers.mjs` bakes the release repository from CLI package metadata or the app's optional `PUDDLE_REPO` build argument. Every app rebuild refreshes the script from that checkout; it resolves the latest release when run, so only installer/repository changes require an app rebuild. GitHub Releases still host the binary archives and SHA256SUMS; new CLI archives must be published before the online installer can fetch them. Desktop remains independent of an installed CLI at runtime, with its existing embedded daemon bootstrap and self-updater.

- **Bootstrap** (shared by local and SSH `launch`): detect platform (`uname -sm`), create a private `0700` Puddle home (or migrate an eligible legacy home as in §2) before writing install state, fetch the tarball — host-side `curl` from GitHub Releases (checksum-verified), falling back to `scp` from the CLI's cached copy for hosts without outbound internet — unpack, then install a supervisor:
  - Linux: systemd **user** unit `~/.config/systemd/user/puddled.service` (`Restart=always`), `systemctl --user enable --now`, plus `loginctl enable-linger $USER` for boot-start without login.
  - macOS: launchd agent `~/Library/LaunchAgents/dev.puddle.puddled.plist` with `KeepAlive`.
  - Neither available: nohup + pidfile fallback with a printed warning that reboot auto-start is not configured. The installer records its choice in `~/.puddle/supervisor`. During SSH launch, if the normal health probe fails, that marker says `nohup`, and the exact recorded PID is dead, the CLI starts `puddled` in a live SSH exec channel and owns it for the frontend's lifetime. It never does this beside a live nohup child, systemd, or launchd daemon. Closing the frontend sends SIGTERM to the daemon and waits for clean shutdown. Independent owners are detached; host-session runtimes may survive or may be stopped by the host’s SSH/login teardown policy. On the next launch surviving owners are adopted; ended owners reconcile to `interrupted` and auto-resume when the host setting is enabled (the default). SQLite, worktrees, logs, agent config and native session refs remain under `~/.puddle`. A recovered SSH connection re-establishes the attached daemon before declaring its tunnel restored. After Shut down stopped it, the attached daemon is suspended: this frontend never starts it again itself, and a request that needs it answers `daemon_unreachable` until the next launch. A nohup daemon that is not attached is stopped by Shut down through its own exit, and started again detached by the helper's `--start-daemon`, which records its new pid in `puddled.pid`.
  - Windows (stage 4; `puddle install daemon` on the local machine writes it): the resident supervisor `daemon\windows-supervisor.mjs` runs the daemon, and `~\.puddle\supervisor` holds `task` or `detached`. `task` means a per-user logon task named `Puddle <16 hex>` (derived from the canonical home) starts the supervisor at logon. Its one action must be `bin\current\bin\puddle-hidden.exe` running `bin\current\bin\node.exe` on the supervisor with `--home` for this home, under the current user. A task with another principal or action is refused, and so is a fork-era action that ran `daemon\supervisor.mjs` or `daemon\puddled.mjs`. `detached` means nothing starts the supervisor at logon. A supervisor is started in this order: an already running one is kept, then the task, then a hidden `puddle-hidden.exe` through WMI, then a detached child of the caller (never inside an SSH session). Only a definite non-run moves on: a task never started (absent, disabled, another account's) or a run refused for lack of a desktop session, and for WMI a non-zero `Win32_Process.Create` return value with no exception. A started task that has not run by the deadline, a failed read after the start, an exception from the WMI call or any other uncertain reply stops the order without another attempt. `host-update.mjs --start-daemon` takes the same claims, Windows install lock, removal fence and selector checks as on POSIX, needs a supervisor that positively reports its daemon stopped and sends it one `start-daemon`, or makes one supervisor start when none runs and nothing answers on the home's host pipe (a probe bounded at 3 s, whose timeout counts as served). A supervisor that appears between that observation and the start refuses the start ("a supervisor appeared during startup; inspect and retry") without sending it a `start-daemon`. The pinned helper also runs coordinated removal and restoration there (§2, Persistent runtimes), refuses purge and every other host management action, the managed update worker and offline continuation on Windows, and the daemon's update coordinator answers `unsupported` to every mutation before any durable write while status still reads.
  - **Agent PATH**: a supervisor gives the daemon a bare PATH (launchd's `/usr/bin:/bin:/usr/sbin:/sbin`), so both the systemd unit and the launchd plist set a PATH that includes the dirs agent CLIs install to — notably Claude Code's native-installer `~/.local/bin` — else the daemon cannot spawn `claude`. The daemon also prepends `config.json`'s `agentPath` (colon-separated, tilde-expanded; default `~/.local/bin:~/bin:/opt/homebrew/bin:/usr/local/bin`, editable in Settings → Sessions) to `process.env.PATH` at boot, so a custom install location works without touching the supervisor. A Windows daemon reads `agentPath` `;`-separated with `~` and `%VAR%` expanded (an entry naming an unset variable is skipped), folds entries already on `Path` case-insensitively, writes the result back under the environment's own `Path` spelling, and treats an absent value or the POSIX default as `WINDOWS_AGENT_PATH`: `~\.local\bin;%APPDATA%\npm;%LOCALAPPDATA%\pnpm;~\.bun\bin;~\scoop\shims;%LOCALAPPDATA%\Microsoft\WinGet\Links`.
- **Explicit daemon installation**: `puddle install daemon [user@host]` invokes the same embedded bootstrap as first connection; there is no public daemon installation script. On a Windows machine (stage 4, local only) the CLI installs in process instead, mirroring the bootstrap's rules: the release zip and `SHA256SUMS` (or a `--tarball` zip with its optional `.sha256`) are staged under `cache\install`, extracted by System32's `tar.exe` into a fresh `bin\versions\<V>~<generation>` after its `node.exe` machine is checked, smoke-tested, receipted and selected through `bin\runtime-current` (only when absent) and `bin\current` junctions under the install lock, and the logon task and marker are written last. A release whose manifest keeps an older runtime gets that runtime release's own zip staged into its own generation under the same lock and selected as `bin\runtime-current` first (a local `--tarball` of such a release is refused). A failed generation no selector names is removed, a selected one of the same release is reused before anything is downloaded, an installation whose marker is missing is finished rather than reported installed, a running daemon of that release is left running and one of another release refuses the install. Downloads are bounded (30 minutes in all, 60 s without data). A completed removal is restored first, through the pinned helper (§2, Persistent runtimes). A fork-era home, a remaining removal fence or a silent host pipe refuses before any write; a host pipe whose reply lacks the home's proof has its nonce rotated, only under the install lock (a reply with the proof is the home's daemon whatever its other fields). The daemon is then started once through `--start-daemon`. Runtime-only installs, URL archives and managed host updates are refused there, including `puddle upgrade runtime` and the `puddle updates` actions. `puddle upgrade daemon` (stage 4, S4-12) upgrades an installed Windows daemon only on a host with no live work: it requires a proven host pipe, no live session, no runtime owner, a supervised daemon and no update or removal record, stages the new generation under the install lock, checks the release's database ceiling against the database schema, stops the daemon once through the supervisor, checks again, selects the release and its runtime and starts the daemon once. An uncertain stop or start is never repeated, a refusal after the stop starts the unchanged daemon once, and the previous generation is kept for a manual return. Windows hooks, the Claude status line and code run wrappers written by an installed daemon name `bin\current\bin\node.exe`, so an upgrade does not break them.
- **Version handshake**: CLI and desktop share the host-control/inspection negotiation in §6. An older major asks for a daemon update before connection; `--no-upgrade` aborts before asking. A newer major refuses with client-update guidance, and a match proceeds silently regardless of app-version skew. The subsequent authenticated `GET /api/version` verifies the data path without a separate upgrader.

`launch user@host` (SSH mode) flow:

1. Open a **master SSH connection** with multiplexing (`-o ControlMaster=auto -o ControlPath=~/.puddle/cm-%C -o ControlPersist=10m`). (`%C` — a hash of the connection — keeps the control-socket path under the Unix ~104-byte cap however long `user@host` is; decision 2026-07-14.) In the CLI, the system `ssh` binary inherits the user's TTY; in the desktop app, it receives an `SSH_ASKPASS` executable backed by a dedicated modal. Password, key-passphrase, keyboard-interactive/2FA, and host-confirmation prompts therefore still come from `ssh` itself and are answered at most once per live master. The desktop bridge authenticates a loopback-only, one-process helper with a random token; secret responses travel dialogue → main-process memory → helper stdout → `ssh`, and are never logged or stored. Every subsequent exec and the tunnel reuse the master connection. Over the master: read the installed version from `~/.puddle/bin/current/VERSION`, falling back to `readlink ~/.puddle/bin/current` only for legacy fixed-version trees (never by executing an unknown `puddled` — a pre-Phase-6 binary would start a daemon on `--version`). A Windows client has no multiplexing, so each ssh child authenticates by itself: the client resolves `ssh` and `scp` through PATHEXT from absolute `Path` entries only, refusing a name none of them has (an `.exe` anywhere on `Path` wins over a batch file; failing one, an npm-style `.cmd` wrapper runs as `node <script>` and any other batch file through cmd.exe with strict quoting, refusing an argument cmd.exe cannot carry, and stopping it stops its process tree), and a Windows client without a console of its own (a detached frontend) starts every ssh child hidden with `-o BatchMode=yes`, so none can open a console window or wait on a prompt. The terminal CLI keeps its console, where Windows OpenSSH prompts.
2. Over the authenticated SSH connection, bootstrap the daemon if needed, then open a dedicated bidirectional control channel to the bundled host helper. On older hosts, stage that helper with the installed Node runtime; legacy inspection reads the master only in the host process and returns validated version and upgrade-impact metadata. Use the shared handshake to ask about older protocols, honour `--no-upgrade`, reject newer protocols, and acquire fresh compatible authority after an approved upgrade. The SSH helper validates requests and reserialises host-update commands with their published wire field names (`cockpit` for inspect/apply), preserving compatibility with older strict hosts after internal normalisation to `frontend`.
   CLI and desktop share the same minified, content-addressed helper. Each new transport verifies its owner-private cached file, size and SHA-256 on the host. On a miss it sends gzip on stdin with a two-minute deadline; the host verifies the decompressed bytes before atomic publication. Local control uses its Unix socket directly.
3. Forward the daemon port advertised by host control, then verify the authenticated API version without a second upgrade decision. The connection-authority handle owns renewal and revocation independently of SSH process identity, debounced tunnel notifications, or an attached daemon’s process lifetime. On recovery, a changed host port rebuilds the forward and a fresh generation must handshake before data access reopens.
4. The tunnel keeps the connection actively alive (`ServerAliveInterval=15`, `ServerAliveCountMax=3` on every ssh spawn — idle NAT/firewall timeouts must not fell it). Its health is judged by the **forward**, not the spawned ssh client: over a multiplexed master a non-OpenSSH server (Tailscale SSH) installs the `-L` on the master and the client exits at once while the forward keeps carrying traffic — and killing that client does not remove the forward (only `ssh -O cancel` does). So readiness is the local listener accepting **plus** an end-to-end probe the daemon answers `/api/version` through (any HTTP status proves the byte path; the authenticated handshake follows), and liveness is a periodic check of that local listener. On loss the master is checked (re-opened if lapsed) and the forward respawned on the same local port; only if that port got stolen is a new one picked and the UI proxy repointed. A forward abandoned on the master is cancelled with `-O cancel` so it does not leak its port. (An earlier `ExitOnForwardFailure=yes` was dropped — those servers trip it even on a working forward.) The tunnel-down/tunnel-up events are announcements, not child-exit telemetry: an outage that heals inside a 2s grace window is silent, unless it follows a restore within 30s (flapping), which announces immediately.

### Frontend lifecycle: background by default

`launch` runs the frontend (UI server + tunnel) **in the background** once ready: the launching process bootstraps interactively (ssh auth prompts happen on its TTY, warming the control master), re-execs itself detached with stdio to `~/.puddle/logs/frontend-<target>.log`, relays that log and any daemon-update confirmation to the terminal until the child reports ready (approval uses a private IPC pipe, closed after startup, and is never persisted), prints the URL, and exits — the terminal may close. `--foreground` keeps today's attached behaviour (Ctrl-C stops the frontend). Either way the frontend writes a record to `~/.puddle/cockpits/<target>.json` (the legacy on-disk namespace, retained so already-running processes remain discoverable) (`target` is `local` or the `user@host` argument; one frontend per target — a second `launch` reports the running one instead of duplicating it) holding pid, origin, protected launcher IPC address, daemon lifetime, and a per-instance nonce the UI server echoes on every response as `X-Puddle-Frontend`. `puddle list` and `puddle kill` trust a record only after verifying pid liveness AND that the recorded origin echoes the recorded nonce — identity, not reachability (the same discipline as the daemon-port probe). Only a dead pid is pruned; a live pid whose origin does not confirm (recycled pid, stranger on the port, frontend too busy to answer) shows as `unverified` and is never auto-deleted — the record is the only handle to a possibly-live process, and `kill` still works on it. `kill` sends SIGTERM (the frontend's clean-shutdown path; SIGKILL after 10s), stopping the UI server and tunnel. On a Windows client, which has no signal another process can catch, `kill` and `refresh` ask the frontend to stop over its proven launcher pipe (`shutdown`) and, after the same 10s, force only a process the Windows process table proves is the recorded one (the pid with a creation time no later than the record's start) or, when the table cannot be read, one whose origin echoes the recorded nonce; a live pid that cannot be proven is refused and its record kept. A Windows client creates its home with a protected DACL before the first record or log is written, and a detached launch to an SSH target first checks that ssh needs no prompt. A persistent daemon and its sessions keep running; an SSH-attached daemon shuts down cleanly, and the CLI says explicitly that host data remains and interrupted sessions can resume on the next launch. Known residue: a detached **CLI** frontend has no TTY or GUI askpass bridge, so if the control master lapses on a host that needs interactive auth (password/2FA), the tunnel's reconnect retries visibly in the frontend log but cannot prompt — `--foreground` is the answer for such hosts, and the only CLI mode Windows (no ControlMaster) can re-authenticate in at all. The in-process desktop frontend keeps its askpass bridge for reconnects.

Use the system `ssh` binary (spawned), not a JS SSH library: it inherits the user's `~/.ssh/config`, agents, jump hosts, password/2FA prompting, and MFA for free. If no key is set up, `launch` works over password auth via the master connection; print a one-line hint suggesting `ssh-copy-id` for a smoother experience.

### Refresh: replace a frontend in one step

`puddle refresh [local | user@host]` (target defaulting to the sole running frontend, as `kill` does) is kill-then-start as one command, for when a frontend is wedged — an SSH drop the tunnel never recovered from, a stale unverified record, a daemon that stopped. It terminates the old frontend whatever its state (running, starting, or unverified; a dead record is just pruned), then runs the full `launch` flow — bootstrap/restart the daemon if it is down, reopen the tunnel, handshake — accepting the same flags. The new frontend **prefers the old UI port** (read from the record's origin; non-strict, unlike `--port`) so an open browser tab keeps its origin and can simply reload.

The same refresh is reachable **from the UI**: authenticated `POST /frontend/refresh {refreshId}` is a frontend-local endpoint, defined in `packages/shared` with the rest of the protocol. It persists browser authorisation before responding `202 {status:'refreshing', refreshId, instance}` and coalesces repeated requests. The CLI launches a detached replacement with invitation output suppressed; the desktop replaces its frontend in-process. The connection banner and ⌘K “Refresh connection” share one controller: poll authenticated `/frontend/status` until the matching refresh id belongs to a different instance whose daemon handshake is ready, then reload. An old instance, mismatched id, `401`, or recovering upstream is never readiness. Ordinary refresh preserves the origin and login. Desktop refresh preserves the route and obtains a fresh invitation if the port changes; the native menu explicitly reloads after replacement. Terminal attachments restore canonical snapshots; disconnected writes are rejected and queued work from an obsolete generation is discarded. Uncertain stdin or mutations are never automatically resent. Detached CLI refresh has no terminal for password/2FA or daemon-update approval; desktop askpass or `puddle refresh` in a terminal handles that case.

### Shut down: stop everything on a host (application 28.57)

Closing Puddle never stops anything. Closing a tab or the last desktop window, Ctrl+C, `puddle kill`, `puddle refresh` and `puddle list` are unchanged, and there is no `puddle stop` command. Shut down is one deliberate action in the UI, offered only by a local or SSH frontend (never the remote or mobile app), on a daemon of 28.57 or later whose frontend reports `daemon_stop` as `service`, `attached`, `detached` or (from 28.64) `windows`. A `detached` host is one whose installer chose `nohup` (P4): its daemon exits on request, its Afterwards line says it stays stopped until the next launch or Start Puddle and that nothing starts it with the host, and remote access there was started outside Puddle and keeps running, so there is no Remote access step. A `windows` host is a local Windows home (application 28.64, P5): Shut down stops its sessions, its daemon and then its background supervisor, so none of Puddle's own processes stays resident. A connector the supervisor parents is stopped first. One another process serves keeps running: the CLI marks it with `connector_kept` (28.65), the review shows it `running` with no Remote access step, and the dialog says "Remote access was started outside Puddle and keeps running." as on a nohup host. The home's logon task is left as it is. The Afterwards line says "Puddle's background supervisor stops too. Puddle starts again when you sign in to Windows, open Puddle or choose Start Puddle." on a home with a logon task (`windows_start: sign_in`), and "Puddle's background supervisor stops too. Nothing starts Puddle again until you open it or choose Start Puddle." on one without (`launch`). Below it, known before the review, the dialog says "Programs an agent opened in their own window or in the background may keep running.", because Puddle holds no job object over an agent's children there and the console reap ends only what is still attached to the session's console. A `none` host does not offer it. A window that already shows Puddle stopped offers Start Puddle instead, and a dialog left open there says Puddle is stopped, with Start Puddle, rather than reading a review. Three entries open the same dialog: the final block of Settings → Host, "Shut down Puddle…" in the ⌘K Actions group and a separated item below Host updates in the host identity menu. The Settings block and the dialog's description say "Stops every session, the daemon and remote access on this host." only on a `service` host, where the services step stops remote access. Elsewhere they say "Stops every session and the daemon on this host." On a `windows` host they say "on this computer", and name remote access only when the review shows its step.

The dialog opens at once from the sessions, projects and profiles the window already holds, with "Checking what is running…" and Shut down disabled until its single review arrives. It names the working sessions under Working now (agents running or starting, terminals with a foreground agent hint), whatever their profile. Pressing Shut down is the consent for exactly those, and there is no switch. Other live sessions follow under Running, with other profiles' sessions in a collapsed disclosure, then what else stops (daemon-owned work and remote access) and what happens afterwards for the host's supervisor. Refusals (an update being applied, a busy installer, a removal, an earlier shut down, a host that cannot stop its daemon) show only Close, plus "Cancel the earlier shut down" for an earlier attempt. A changed review is read again in place, never resent. A reply lost after the stop was sent is shown as unknown and observed, never retried.

The Stopping view ticks Sessions, Remote access and Daemon. Stopped repeats what stopped and the Afterwards lines with "Start Puddle". Incomplete names each survivor and why, says nothing was killed, and offers "Shut down again", which opens a fresh review. On a `windows` host whose daemon is proven stopped but whose supervisor did not exit, Incomplete says "The daemon stopped, but Puddle's background supervisor did not exit. Nothing was killed. Signing out of Windows ends it.", adds "Remote access stays off until Puddle's background supervisor next starts." when it stopped a connector, shows the window as stopped and offers Start Puddle instead of Shut down again. The daemon's start is refused while that supervisor still answers as stopping, and `puddle refresh` meets the same refusal, so a Start that fails there says "Puddle did not start. Its old background supervisor may still be exiting. Wait a moment, then open Puddle again. If it still does not start, sign out of Windows and back in, then open Puddle." in the dialog and the strip, never to run `puddle refresh` or to press Start again. The refresh ends the window's own frontend before its launch, in the browser frontend and in the desktop shell, so after a failed Start nothing serves that window and a second Start fails at once. A supervisor that has closed its pipe but not exited does not block a Start: a new supervisor starts beside it, and the old one starts nothing more. When the dialog closes over a stopped host, the connection banner shows a calm strip, "Puddle is stopped.", with "Start Puddle", instead of the lost-connection banner. After a Windows supervisor that did not exit, the strip and the dialog's "Puddle is stopped" view (shown when no attempt is followed) both add the supervisor line. That view also shows a failed Start's line, since the strip is hidden behind the dialog. Start first reads `/frontend/status?probe=1`. A daemon that answers is resumed in place, without a reload. Otherwise Start runs the ordinary frontend refresh, whose launch flow starts the daemon and restores remote access. A stopped window that becomes visible probes the same way at most once every 30 s, so a daemon started elsewhere is noticed without polling. While the strip shows, reads pause and a change made from the page fails at once. Nothing is queued for the next daemon: a change that paused anyway is dropped at Start, with one notice that it was not sent, and the browser's own online event cannot lift the hold. After a Start's reload, a `connector_restore` of `restored` shows one notice that remote access is back. A `failed` restore warns once in every window of that frontend that remote access may stay stopped until the next boot or login. Sessions stay stopped after a shut down and are resumed one by one from the sidebar.

`GET/PUT /frontend/local-sync` is the machine-shared settings store behind Settings → Remote & Sync (§11), backed by `~/.puddle/local-sync.json` on the client. It uses browser authorisation and exact frontend Host/Origin checks, independently of upstream availability, as do `/frontend/status` and `/frontend/refresh`. Entries remain keyed by profile name, with read-merge-rename writes; embedded servers without a store answer 404 and hide the feature.

`GET/POST /frontend/remote?profile=<profile_id>` (profile-scoped since protocol 22.0) powers **Settings → Remote & Sync** in browser, Electron and development frontends, for the selected profile on the local/SSH host open in that window. Query caches and pending sign-in handoffs follow that profile; switching it discards the old handoff. GET projects connector availability, configuration, supervision, relay status, public origins/identity and device grants; it never returns host private keys, routing credentials or service-account tokens. POST validates the shared discriminated command schema and dispatches enable, pair, devices, approve, status, revoke, disable, reset or registration deletion through the existing host transport. Protocol 19.1 adds confirmed registration deletion and optional `canDeleteRegistration` status, independently detected from the connector’s advertised capability; profile controls require the connector’s `frontend controls 2` capability; older connectors report upgrade-required. Deletion disables access durably, revokes this profile’s browsers/invitations and removes its saved configuration, returning settings to Not configured. The host identity and revoked audit records remain; agents continue running. The live connector refuses later administrative requests which could recreate the deleted registration. Offline deletion requires an absent/refusing control socket, never a timeout or uncertain acknowledgement. Deletion and registration replacement first retain the old routing context in an immutable private `remote/profiles/<profile_id>/retired/` file, keyed by the service/host/credential digest. At most 32 pending records are retained; files are 0600 under a 0700 directory. Cleanup makes bounded two-second machine-only requests immediately and every 30 seconds, removing credentials only after an explicit 204; older/unavailable services and lost acknowledgements remain retryable. The supervisor stays running with no active registrations, retrying pending retirements and watching for newly configured profiles. Legacy retirements remain under `remote/retired/`. Ordinary disable/offline status preserves the registration. Deletion is local/SSH-only and absent from the encrypted remote admin schema. The relay account-list record is retired automatically once the service is reachable. Entries left by older connectors whose credentials were already erased can be removed explicitly using the confirmed Remove action in remote Settings → Hosts; names alone never identify a stale registration. Host-command values go through JSON stdin to fixed connector commands. Registration verifiers and routing credentials never enter shell commands, URLs, registry records or logs. The gateway requires exact Host/Origin and browser authorisation, rechecks authorisation after discovery immediately before mutation, serialises concurrent operations and does not replay uncertain writes. Controls remain independent of relay and daemon availability. Older connector builds are capability-detected and request an upgrade instead of receiving unsupported flags.

The section shows the last status it read in this window at once when it opens again, kept for 30 minutes per profile, and reads again behind it (roadmap responsiveness L5). While that read runs, a status read before this opening, or longer than a poll ago, has "Checking again · last read <time>" in quiet text beside its label. The mark changes no label and disables nothing, and an ordinary poll of a status read in this opening is not marked. It polls every 30 seconds, every 5 seconds only while a pairing invitation is shown, and never during an explicit operation. A failed read keeps the last status and every action as they were and says in an alert that the status shown is the last one read. Only an explicit operation, or having no status at all, disables the actions, and the host checks each action again when it runs. The frontend process keeps the selected connector's capability answer, keyed on the tree that `bin/current` selects (`cli/src/lib/host/remote-access.ts`). Every status and action still runs one probe that reads the selection, and the probe starts the connector with `--version` only when the selection differs from the cached one. Published trees are never overwritten, so a new selection is the only way the answer can change. A selection outside a plain path pattern is never cached or quoted back to the shell, and a missing connector or a failed probe clears the answer. Inspection and the registration secrets' stdin path are unchanged.

Desktop enablement takes the two editable HTTPS origins (initially `https://puddle.waddlelabs.ai` for the application and `https://charles.waddlelabs.ai` for the relay), a host name and browser sign-in, or reuses an existing registration. The frontend prepares the verifier and public challenge in memory before enabling Sign in and enable. Its click opens a tab synchronously in the UI browser, or the system browser on the Electron machine, including when the frontend targets an SSH host; no opener command is sent to the daemon. The signed-in account confirms the matching request identifier, then the frontend polls every two seconds and submits the private verifier once through the existing connector enable command. Cancellation, expiry or closing settings discards the verifier; polling stops after an error and uncertain enablement is never retried. Changing a disabled registration replaces its displayed fields with the editable form in place, with one submit action and Cancel restoring saved values. The CLI retains manual registration-code entry. Both paths require supported persistent supervision. The UI never starts a connector tied to the frontend's lifetime. Pairing displays a transient QR/link with expiry; pending browser cards show their exact key before approval. Pair, disable and Delete registration share one wrapping action row. Connected browsers sit under the shared, initially collapsed disclosure in desktop settings. Desktop and remote pairing QR codes share a resolution-independent SVG renderer, with a four-module quiet zone and rounded white surface. The QR surface uses the light theme’s primary foreground ink in both themes to retain scanning contrast; pairing links follow the surrounding theme’s primary text colour. Status and device rows refresh every five seconds while settings are open, with no background-window polling. Disable/revoke detach viewers without stopping agents. Host identity reset is a local/SSH-only recovery action with explicit confirmation; it disables this profile’s access and revokes its devices/invitations. Registration verifiers are cleared before enablement and invitations disappear when the settings view closes or they expire. Only public status enters the query cache.

Implement the CLI as a thin `bin` wrapper over library functions in `packages/cli/src/lib/` (bootstrap, tunnel, attach are all importable). That seam now has **two consumers — one codebase, two downstream builds**: the `puddle` bin, and the desktop shell (`packages/desktop`, Electron), whose main process calls the same `startLocal()` through the deliberate embedder surface `packages/cli/src/lib/index.ts` and points a `BrowserWindow` at the embedded frontend's `http://localhost:<port>` origin (same UI assets, same invitation bootstrap, same authenticated gateway — the web app cannot tell the shells apart except by the preload bridge `window.puddleDesktop`, which exists solely for capabilities a renderer lacks, e.g. raising the OS window from a notification click). Shell-only concerns in the desktop package: external links and `vscode://`/`cursor://` deep links are handed to the OS; on macOS the native title bar is hidden (`titleBarStyle: hidden` with inlaid traffic lights) so the web app's top bar — which detects the bridge and becomes a drag region insetting 84px for the lights — IS the title bar (blank space around the top-right controls also supports native dragging and the system title-bar double-click action; buttons and the profile rename field remain interactive; one 36px height in every shell and window state, with `trafficLightPosition.y` derived from it so the lights stay centred on the host name; full-screen drops the inset and the name EASES to the left edge rather than jumping, while the height never moves), and launch bounds fit within the primary display's work area, horizontally centre a narrower window, and always bottom-align it so even a preferred-height window in a slightly taller work area meets the lower edge while retaining native rounded corners and shadow; `POST /frontend/refresh` maps to an in-process stop-and-restart preferring the old port (also reachable as **File → Refresh Connection**, ⌘⌥R, for the focused window — the menu path works even when the page is too wedged to serve the banner); and quitting the app normally stops only the UI server — a supervised daemon keeps agents running, while an SSH-attached fallback is cleanly interrupted and resumes on the next connection. Anything both shells need MUST live in `lib/`, never be duplicated in either shell.

On macOS the native app role is explicitly named **Puddle**, not its scoped npm implementation name, so the menu reads **About Puddle**. The About panel keeps the ordinary app version as its application version and uses the native build-version position for `Protocol <major>.<minor>`, producing one compact line such as `0.0.44 (Protocol 16.1)`.

**Desktop remote hosts.** File → "Connect to SSH Host…" (⌘⇧O) prompts for any ssh destination and runs the same `connectRemote()` the CLI uses — bootstrap over the master connection, tunnel, handshake — opening **one window per target** (local or `user@host`), which mirrors the CLI's one-frontend-per-target model and the web app's one-daemon-per-origin assumption. The host picker and SSH prompt stay open until a destination window exists; after native prompt closure completes, the shell explicitly raises that destination so focus cannot return to an obscuring previous window. Successful targets land in the host picker and a File → Recent Hosts submenu (hostnames only, in `~/.puddle/recent-hosts.json` — durable client state that survives app updates and reinstalls, migrated once from the pre-2026-07-28 userData location; never credentials — auth stays the system ssh's business). When `ssh` needs interaction, OpenSSH invokes the app's short-lived askpass helper and the app presents a serial modal: secret responses are masked, while host authenticity is an explicit Yes/No confirmation. Cancelling fails the SSH attempt. Authentication requests carry the original SSH target, independently of the displayed prompt: a new request for that target cancels its older visible or queued request and destroys the stale window before opening another; distinct targets remain serial. A helper disconnect or exiting SSH parent also removes its pending prompt, and app shutdown cancels the queue. Background reconnects therefore retain at most the latest request per target, rather than accumulating stale password or 2FA dialogues. Each dialogue displays the original target and attaches to that target’s frontend window, using the connect dialogue or host picker only while no frontend exists; focus on another host never determines ownership. Closing a host cancels its visible or queued request, and helpers arriving after the host closes or its initial connection fails are rejected without opening a window. The same helper remains available when an open desktop frontend reconnects after its master lapses. Closing a window stops that frontend's UI server and tunnel; a supervised remote daemon and its agents run on, while an SSH-attached fallback is interrupted and resumes from disk when the host is opened again.

**Desktop new windows and restore** (decision 2026-07-28, restore broadened 2026-08-13). A fresh install with no remembered windows, reopening from the dock after explicitly closing every window, ⇧⌘N (plain ⌘N belongs to the renderer's New untitled file — §11 Hotkeys), Window → New Window, and the macOS dock icon's right-click New Window all open the **host picker** — a small chooser listing "This machine" (local) on top, then recent hosts, then "Other SSH host…" (which hands over to the ⌘⇧O prompt). Clicking a row opens (or raises) that target's window; nothing connects until the user picks. The shell records opened targets immediately in `~/.puddle/reopen-windows.json` (never credentials), removes explicitly closed targets, and refreshes every still-open window's normal bounds, display id/label/work area, and — on X11 when available — EWMH virtual-desktop index before a clean app quit (including ⌘Q); the next launch reopens that standing set. Writes replace the state file atomically. Pending or failed reconnects retain their saved entries, so quitting during startup or while a host is offline cannot erase them. macOS activation and a second app launch do not open a competing picker while restoration is in progress; closing an SSH authentication dialogue during restoration does not quit the app. Connections that finish after quit begins are stopped without opening windows. macOS and X11 restore each window's monitor-relative position, clamped into the current work area and falling back to the primary display when its former monitor is absent. X11 sets `_NET_WM_DESKTOP` before mapping the restored window so it returns to its former virtual desktop without moving the user there; this is best-effort when `xprop` or an EWMH window manager is absent. macOS exposes no public stable Space identifier or API for moving a window to a particular Space, and native Wayland deliberately leaves window placement and workspace assignment to the compositor, so those platforms restore on the OS/compositor's chosen virtual desktop without private or compositor-specific hooks. A window the user explicitly closed has already left the set, including the last window whose close causes the app to quit, so it stays closed. SSH authentication can surface through the normal askpass modal, and if no target reopens the picker takes over. The picker is shell chrome like the connect prompt (its own tiny HTML + preload, outside the web app's token system).

**Desktop packaging.** The release workflow packages the app per tag (dmg + zip on macos arm64, AppImage on linux x64 and arm64, built on native runners with extraction/content/architecture checks; checksums join `SHA256SUMS`). `MAC_CERT_P12`/`MAC_CERT_PASSWORD` enable Developer ID signing under hardened runtime; `APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID` add notarisation. Without certificate secrets, macOS releases use an **ad-hoc app signature** (`mac.identity=-`, hardened runtime and notarisation disabled because ad-hoc frameworks have no Team ID for library validation), and CI verifies the complete bundle with `codesign --verify --deep --strict` before publishing. The ad-hoc branch unsets `CSC_LINK` and `CSC_KEY_PASSWORD`: GitHub exports missing secrets as empty strings, which electron-builder otherwise interprets as a certificate path relative to the desktop directory. Desktop release packaging loads `packages/desktop/electron-builder.cjs`, extending the YAML configuration with the installed, lockfile-pinned Electron version and official npm-package checksums. It uses the modern download-options branch (`force: false`) so the downloader verifies every archive without a separate checksum-file fetch; verification is never disabled. `packages/desktop/scripts/package.mjs` retries transient HTTP/network download failures at most three times, with 10/20-second backoff; permanent errors, checksum failures and signals stop immediately. Every desktop packaging branch passes `--publish never`; only the release job publishes the complete, verified artefact set. Disabling signing with `mac.identity=null` leaves Electron’s linker signature with no bound Puddle identity or sealed resources, failing bundle verification. Ad-hoc signing requires no Developer Program membership and supplies no Developer ID trust or notarisation; Gatekeeper approval and notification authorisation remain separate. A valid seal alone does not establish notification delivery; installed-app acceptance must cover permission, banners, clicks and upgrades.

**Desktop self-update** (decision 2026-07-28). No Squirrel and no electron-updater — Squirrel.Mac requires a trusted signing identity, while releases without certificates use ad-hoc signing (above) — so updates take the CLI's own path: `lib/desktop-update.ts` checks the GitHub releases API, downloads the platform asset into `~/.puddle/cache/desktop/<version>/`, verifies it against the release's `SHA256SUMS`, unpacks (`ditto` for the mac zip; the AppImage is the artefact itself), and swaps via a detached `/bin/sh` helper that waits for the app to exit, moves an existing install aside when present, moves the new one in (copy fallback across volumes, restore on upgrade failure), strips `com.apple.quarantine` recursively from the installed bundle (a no-op in the normal path — belt and braces against a bundle that acquired the attribute some other way), and relaunches. On Linux the swap targets `$APPIMAGE` — the running file's own absolute path — so a user-relocated AppImage updates in place, keeping the path launchers point at (the version-in-filename going stale is accepted). Fetches carry no Gatekeeper quarantine (only opted-in apps like browsers attach it — the same reason the curl-piped install.sh works unsigned), and the trust model is exactly the daemon bootstrap's: the GitHub release is the root of trust, the checksum guards transport integrity; signing can later replace the swap mechanism without touching the UX. The shell polls half-hourly when running from a real install (never in dev; six-hourly through v0.0.34), stages silently, and offers a **dismissable toast** ("Restart to update") through three preload-bridge members; the renderer never sees URLs or paths. The toast replaced a permanent bottom bar in v0.0.29 (decision 2026-08-05): dismissing it parks the offer until the next staged version or app launch, since an update demands nothing immediate. An update relaunch inherits the ordinary durable window restore above, so it lands on the same targets without a separate one-shot path. Because the check asks `releases/latest`, an app several versions behind stages **only the newest release** — and the staging cache self-cleans: each successful stage prunes every other version under `~/.puddle/cache/desktop/`, and boot prunes the lot (`pruneDesktopUpdateCache` in `lib/desktop-update.ts`; a leftover stage is re-downloaded fresh by the next poll anyway), so successive releases cannot accumulate one download per version. `puddle upgrade desktop` drives the same pipeline from a terminal while the app is closed (a running app must use its toast — an external swap would wait on a process that isn't exiting). On macOS it is also the first-install path: when neither `/Applications/Puddle.app` nor `~/Applications/Puddle.app` exists, it downloads the latest release and installs into system `/Applications` when writable, otherwise creates and uses `~/Applications`; the helper does not require an old bundle to move aside. On Linux, `puddle install desktop` supplies the otherwise-missing conventional path and the running AppImage continues to update itself in place. The release workflow still publishes no electron-updater metadata (`latest-*.yml`/blockmaps) — nothing consumes it. The app icon is the puddle mark in dark-theme gold on navy, from two committed sources rendered by `scripts/render-icon.sh`: `packages/desktop/build/icon-mac.svg` (full-bleed → icns; macOS 26+ masks icons into its own squircle and plates self-rounded artwork on white) and `icon.svg` (self-rounded squircle → png, for Linux, which applies no mask). The same render command refreshes `packages/web/public/puddle-app.png` for web installation, touch and notification icons. The favicon (`web/public/puddle.svg`) and theme-aware inline `PuddleGlyph` share the supplied circular mark's geometry and 120-unit stroke.

### Desktop window ownership (implementation in progress)

Application 26.14 adds the preparatory project extraction/return projection and
private destination planning command. A durable returned-project record retains
the closed workspace outside the native reopen set and remains in the combined
profile seed. A host destination can accept that exact revision through the same
staged handoff, with no live source renderer. Cancellation retains the return
record; commit consumes it atomically. Project-based layouts move the selected
tree intact; profile-wide layouts partition tabs by session ownership, with
untitled drafts following the current project and unknown sessions remaining in
the source. Returning merges with other host work, preserves duplicate editors,
remaps pane/view identities and rejects conflicting dirty text.

Application 26.15 exposes project windows from dashboard and sidebar context
menus. One main-process registry resolves open/focus and navigation for the
registered host/profile/project. A shared renderer routing boundary mediates
links, imperative navigation and initial/history visits before mounting a second
project workspace. Native session destinations retain explicit activation.
Detached windows can ask their host to open another project, creating the host
window if necessary; ordinary work in a detached window does not require one.
Explicit project close checkpoints its latest workspace into the return record;
Command-Q retains its open arrangement. With no host open, the project menu's
return action uses that same close policy. The next host visit accepts the returned workspace, or
an explicit new-window action reopens the retained project. Failed native creation
keeps the return record available. Profile-layout extraction removes moved views
from historical slices; returning lets the next mode transition derive the
project's latest slice.

Application 26.16 adds project drag-back from its existing sidebar label, in both
expanded and collapsed presentations, onto a host window. The host highlights
the drop surface; a cancelled drag clears that highlight. Main validates a
single-use offer for the same host/profile and requests the source's return.
The source releases its models before its final capture so cleanup edits enter
the handoff. The host plans and mounts the complete project workspace through
the existing project merge, preserving mixed-project tabs and retained drafts.
Destination acceptance and source confirmation atomically commit content and
remove the project owner from the reopen set; native dismissal follows that
durable result. Cancellation restores the source; uncertain outcomes remain
fenced for recovery. The menu return action uses this live handoff when a host
is open. Select the same profile in the host before returning. Native reload
respects saved active editor tabs instead of replaying the last session binding;
explicit native session/notification activation is consumed once.

Application 26.21 coordinates native host-wide effects through the registered
window set (`windows/effects/`). One ready window owns automatic host-update offers
and their polling; a host window is preferred, with a detached successor after
closure, crash or renderer navigation. Explicit Settings views retain their own
status observation. One app-wide window owns the desktop self-update offer.
Losing ownership dismisses that window's offer; ordinary React remounts retain
existing offers and their dismissal state. No extra GitHub poller is introduced.

Attention events claim one delivery decision per host, including optional sound.
Live notifications and sounds are limited to the window's selected profile; events
from other profiles are dropped before claiming delivery. Application 28.36 adds
optional private desktop profile registration and profile-scoped claims. Registration
is bound to the ready renderer generation and removed on profile exit. Only live
registered windows in the event's profile participate: the focused renderer is
preferred, otherwise that profile's host or a surviving detached window decides.
Profile changes during asynchronous lookup cancel delivery. The renderer checks the
registration capability before sending the optional claim field to older shells.
Modern event ids are consumed in a bounded 2048-entry ledger; legacy status-only events use a two-second duplicate-delivery window.
Lost claim replies never fall back to uncoordinated delivery. Native notification
objects live with the host's window set, survive closing their original window,
and route clicks through a surviving window. The renderer resolves the target
project's actual profile, focuses an existing detached session pane when present,
and otherwise uses the shared project-window router. IPC uses the existing exact
origin/main-frame boundary. Browser and older-shell delivery also filters by the
selected profile; older shells retain their existing host-wide claim election.

Application 26.22 makes explicit native pane closure review dirty files and
untitled drafts through their existing tab dialogues. Review dispatch acknowledges
immediately; user decisions do not hold the bounded command queue open. Main
accepts completion only from the registered pane main frame, checkpoints its
current renderer generation and refuses closure while dirty buffers or untitled
tabs remain. Repeated requests coalesce. App quit/checkpoint cancels pending review
and preserves the normal reopen set; approved individual discards remain applied
if a later tab's review is cancelled. Untitled deletion waits for local draft PUTs
before DELETE so cleanup cannot recreate the discarded draft. No close review
stops terminal sessions or writes worktree files. Missing-project recovery reuses
the same file/untitled review controls; detached windows retain their fixed profile
identity when that profile disappears so retained text remains accessible. Drafts
without authoritative tabs appear in a recovery disclosure without unmounting the
healthy workspace. Their explicit discard removes only this window's recovery
copy, leaving independently cached drafts intact. Approved untitled deletion accepts
the daemon's canonical `404/not_found` as confirmed absence; other failures retain
the draft. An unavailable renderer still needs reload before review. The last
explicitly closed window is excluded from quit recovery even
when Electron emits `window-all-closed` before its registry cleanup.

File closure counts the complete renderer working set, including inactive tabs
and parked project slices in the active layout mode. Closing one of several
views keeps their shared dirty model, pending draft writes and native recovery
registrations; only the final view requests discard. The check runs again at
approval so a view opened during review retains the draft. Session/path/root
identify the shared file; commit and untitled models remain separate. Independent
native windows retain their own close review and recover their own dirty text
after a sibling discards its copy. This policy lives with workspace tab closure
and reuses the existing editor controls in healthy and recovery presentations.

Native source/preview transfers also retain the existing editor dependency patch:
Monaco's global hover factory resolves its renderer-wide standalone service,
never a diff editor's disposable child service. Removing a source view and its
hidden dirty-diff controller cannot leave later hover/suggest construction pointing
at that disposed service. This changes editor service lifetime, not buffer ownership
or the existing shared source/preview components.

Document titles have one composition owner under `shell/title/`: the mounted
workspace shows only its project name. An isolated pane shows its active file's
basename or session label, following tab switches. App/host prefixes, suffixes and
waiting counts are omitted from workspace titles. These names take precedence
over the shell's host-wide status title. Unrelated session status events cannot
erase a project or pane window's identity. Leaving the workspace reveals the latest shell title;
stale effect cleanup cannot erase a newer workspace title. Browser/mobile shells
use the same ownership rule.

Native startup retains unavailable file/session references instead of pruning
their tabs against the current session list. Missing sessions have an explicit
placeholder. When an original file/draft cannot be read, `windows/recovery/`
observes the existing editor query and exposes retained unsaved text through a
read-only selection surface and local download. Retry restores the normal editor
and its existing draft/conflict rules; recovery never recreates a host file or
executes saved content. Existing file-tab discard confirmation also recognises
retained native drafts before a Monaco model can load. Failed project lookups
show a retryable native placeholder with retained drafts, using the window's
profile context. These placeholders preserve arrangement state and can acknowledge
mounted layout recovery. Browser restore pruning keeps its existing policy.

The native shell now separates one host frontend connection from its native
window records (`desktop/src/windows/`). Its `hosts/`, `persistence/`, `lifecycle/`
and `transfers/` directories separate connection management, durable state,
renderer commands and ownership changes. The web window feature similarly groups
state, transfer projections, drag handling, navigation, lifecycle and menus, with
window context and composition at the root. Private shared contracts live under
`shared/src/desktop/windows/`; package exports remain stable. Connection establishment and refresh
are shared per target; only closing the final associated window retires that
connection. Reopen state retains stable host/project/pane identities and native
placement. Legacy target-only entries migrate to host windows.

Application 26.7 defines private desktop working-set and transfer schemas. Main
binds IPC to the registered window's exact-origin main frame. Desktop working
sets and dirty-buffer snapshots have durable revisions outside the renderer;
browser windows retain the sessionStorage/profile-seed semantics below. Desktop
seed writes combine the host and its detached workspaces before updating the
existing last-writer-wins profile seed. Transfer preparation retains the source;
acknowledgement commits source/destination revisions atomically. Restart cancels
unaccepted preparations, without reversing a committed transfer.

Application 26.8 adds the private lifecycle and pane-transfer bridges. Native
close and app quit checkpoint registered renderers before teardown, with
bounded exact-window acknowledgements. Failure cancels closure and releases the
interaction fence. App quit preserves the arrangement; explicit closure removes
its window from the reopen set. A renderer crash can restore its last durable
snapshot. Application 26.10 also checkpoints native Reload/Force Reload and
in-app reload requests. Host refresh saves every affected window before replacing
the shared frontend, then resumes renderers that remain on the same origin.
Refresh and reload are serial per host; a failed save prevents navigation, and
Command-Q drains pending navigation before its final checkpoint. Window opens
wait for that host's navigation; transfers cannot start during it.

The pane transfer projection preserves the selected pane intact, including
mixed-project tabs; its current project becomes the detached window's anchor.
Source duplicates retain their recoverable dirty text. Inactive historical trees
do not authorise recapturing a moved source model during React cleanup. A pane's
tab-strip context menu now opens it in a dedicated native window. The destination
mounts read-only captured content before signalling readiness; the source rechecks
its capture before committing both ownership revisions. Cancellation, timeout and
renderer failure leave the uncommitted source intact. Lost replies are observed.
Either registered participant can observe the outcome and its own working-set
revision. A destination whose acceptance reply is lost adopts a confirmed commit
through its normal completion path, including releasing the interaction fence;
it never repeats acceptance or a move. Missing or unconfirmed outcomes retain
recovery protection, and cancellation uses the coordinator's rollback command.
Unexpected dirty edits arriving after confirmation remain open in the source for
review and are checkpointed as additional recovery state. A whole-pane move does
not close the source native window or stop its sessions.
Pane-local view keys are translated from the source layout scope into the
detached window's profile scope, so saved editor selections and view positions
remain addressable without changing the user's project-layout setting.

Application 26.9 adds file/session context-menu actions using the same pane handoff.
An existing source view moves; an unopened item starts in a new pane. Other source
views keep their dirty buffers. A matching detached pane on the same host/profile
is raised and its requested tab activated instead of creating another window.
Tree rows and path-backed tabs share the existing file menu; other editor tabs
receive the native action without unrelated file-system actions. Session opens
keep the same session reference and do not launch or restart a runtime.

Application 26.11 adds menu-based pane return to existing host/project windows.
The destination must share the host and selected profile. It freezes its current
revision, plans the merge, releases mounted views and remounts the shared workspace
with the staged content before acknowledgement. Dirty conflicts reject the move;
clean duplicate editors adopt incoming text. Cancellation restores the original
state and route; staged routes do not become durable until commit.
When the destination renderer disconnects, durable cancellation clears its pending
presentation work after rollback; a replacement renderer reads that saved state
and can accept another transfer. A surviving destination remains fenced until its
rollback acknowledgement arrives when only the source disconnects. Imported view
positions take precedence over old renderer caches. After commit the source
releases its models and checkpoints once more; only an empty source with no dirty
buffers retires. Remaining tabs or late drafts stay visible. Retirement failure
does not repeat the transfer. With no destination open, the pane remains independent
and its menu directs the user to open a host/project window before returning it.

Application 26.12 connects native pane dragging to that same handoff. The detached
strip's blank area (or its thin single-tab edge) offers the whole pane. Main binds
a one-minute, single-use nonce to its registered source and validates the live
same-host/profile destination before dispatching a source move command. Drag data
contains no document content. A positioned drop selects the destination's visible
project; centre drops place the pane to its right. Invalidated or consumed offers
never redispatch after a lost acknowledgement. Ordinary browser pane dragging
continues through dnd-kit; native OS drag acceptance remains pending.

Application 26.13 extends the same registered handoff to file/session sidebar and
native tab-strip drags, including drops into an existing pane window. A strip or
centre drop inserts and activates a permanent tab; edge drops split the target.
The destination preserves its other tabs/drafts, rejects conflicting dirty copies,
and imports only the moved tab's view positions. Existing source views move;
unopened rows create views, while other duplicate source views retain their text.
Stale following-preview targets cannot substitute another file for a dragged tab.
Fixed destination identities retain their project anchor; host destinations use
the visible project. The source keeps its project route without a moved session's
URL suffix. Empty detached sources retire through the existing final checkpoint.
Within a native window, tab drops reuse layout moves and preserve sidebar-copy
semantics; keyboard dragging retains dnd-kit. A detached single-tab edge continues
to offer its whole pane. Companion filesystem/archive/reorder payloads are local
to their native window/host/profile; foreign or unscoped references cannot mutate
local resources. Ordinary browser payloads and dragging retain their existing path.

The shared workspace can render full host, headerless project, and pane-only
presentations; detached windows use native title bars. Named window arrangements
use the host Layouts popover; native OS acceptance remains in progress. See
`docs/roadmap/windows.md` for the full contract and `docs/acceptance/windows.md`
for implemented behaviour and verified scope. These foundations do not yet
constitute the complete detached-window feature.

## 11. Profiles and projects

The collapsed right rail's session island grows only to the available space between
its fixed controls and bottom archive button; overflow scrolls inside that island.
Project groups do not acquire independent outlines or backgrounds. Collapsed project
abbreviations shrink only as needed to show their full text without ellipses, capped
at the normal label size. Recalculate on rail width and UI font changes.

The right session sidebar keeps every non-archived project visible as a navigation target, including projects with no sessions. Expanded groups use clickable project-name headers; the collapsed rail shows a **≤5-character uppercase abbreviation** within a single content-sized, scrollable session island, with horizontal dividers between projects (the project's stored `abbrev` — chosen at creation, editable with the name in the homescreen card's Edit dialogue — or derived from the name's first five characters when unset) and uses the session's agent or terminal glyph; the label's tooltip shows the full project name. A **double-click** on any project's label opens that label's own MENU — the same one a right-click gives (decision 2026-08-05, replacing the double-click-to-rename of 2026-08-03): renaming is one of several things the menu offers, so jumping straight into the rename editor chose for the user, and the abbreviation editor in particular opened over a 5-character label that gives no hint it is a text field. The double-click's own first click navigates, making that project active; a single click still just navigates; and the editor is one click further in, under "Change project name" / "Change project abbreviation" (commit on Enter/blur, Esc cancels). A project name (header or collapsed label) right-clicks into a menu that starts a **new agent or new terminal in that project** — the same create dialogue the sidebar's fixed controls open, seeded with that project — and, below a divider, **edits the label under the cursor**: "Change project name" on the expanded header, "Change project abbreviation" on the collapsed rail (each menu offers exactly the field that header shows, so neither surface has to host an editor for something it does not display; since 2026-08-05 this menu is also what the double-click opens, making it the one route to the editor). The name also **drags to reorder projects**: while a name drags, every group's session list collapses so only the names reposition, and the drop persists into the same `profileSettings.projectOrder` the homescreen cards drag (one source of truth for project order, both sidebar modes). With `showAllProjectSessions` off (§12), other projects retain their labels while their sessions are hidden.

Profiles are identity, not auth. First load shows a profile picker (create-or-select), remembered in localStorage.

The new-session account picker sorts alphabetically by its displayed `agent-type/account-label`, without changing the profile's configured default account.

### Chat projects

A chat project (application 28.55, chat mode C30) is an ordinary project whose folder Puddle created for chatting, marked `kind: 'chat'` (migration 056). Every other project is `code`. A project still needs a git repository, so Puddle runs `git init` in the new folder rather than adding a project type without one. The unborn `main` branch works because chats share the clone.

- **Creation.** `POST /api/projects/chat {profile_id, name, parent?, abbrev?, colour?}`, local and SSH only. The folder is `<parent>/<slug>`, where the slug keeps the name's letters and digits (any script, lowercased, accents dropped), joins every other run with `-`, is cut to 64 characters, becomes `chat` when nothing is left and gains `-chat` after a Windows device name. Without `parent` the profile setting `chatProjectsRoot` is used (default `~/puddle-chats`, so `%USERPROFILE%\puddle-chats` on Windows), created when missing. An explicit `parent` must already exist. The setting and `parent` must be absolute or start with `~/` (`chatProjectsRootRefusal`), and the settings route refuses another value with 400 `invalid_chat_projects_root`. The setting names a host folder, so it is host-local and never synced.
- **Never in a foreign place.** The folder may not lie in or under the Puddle home, any account folder, `~/.claude` or any folder named `.claude` (400 `chat_folder_forbidden`). The check runs on the path as given and again on real paths once the parent exists, so a linked parent cannot move it there. On macOS it ignores case and Unicode normalisation, as the default volume does.
- **Seed.** The folder is created without `recursive`, so an existing one is 409 `chat_folder_exists` and stays untouched. Then `git init` (with no inherited `GIT_*` variables) and `HEAD` set to `refs/heads/main`, `CLAUDE.md` with the name as its heading and a comment, an empty `uploads/`, and `artifacts/INDEX.md` holding only `# Artifacts` and an empty table with the columns Title, Local file, Link and Publishing account. Files use exclusive create. The repository is registered with fetch off and no base branch, and the project row is written in the same transaction. A failure after the folder was made removes that folder and nothing else. A taken project name is 409 `project_exists` before anything is written.
- **Agent seed.** Then each agent adapter's optional `chatProjectSeed()` adds its own files (chat mode C31). Every path is checked before anything is created: relative, `/` separated, no empty, `.`, `..` or `.git` segment in any case, no segment ending in a dot or a space or naming a Windows device (`nul`, `con.txt`, `com1` and the like, in any case), no `:`, backslash or control character, at most 64 KiB per file, and no two paths (ignoring case) the same or one inside the other. A bad seed fails the request with 500 before the folder exists. Each file is an exclusive create inside the new folder, a missing folder on the way is created without `recursive`, and a link is never followed. Claude Code seeds its assistant output style, `.claude/output-styles/puddle-assistant.md` (name `Puddle Assistant`, no `keep-coding-instructions`, so Claude drops its software-engineering instructions), and `.claude/settings.json` holding only `{"outputStyle": "Puddle Assistant"}`. The style asks for a general assistant that answers in the chat in Markdown, writes anything worth keeping to `artifacts/` first and adds its row to `artifacts/INDEX.md`, publishes from that file, never gives an unpublished link, and reads attachments from `uploads/`. Project settings outrank user settings, so it applies on either account and no config folder changes. Puddle never rewrites the seed, and `/output-style` writes `.claude/settings.local.json`, which stays the owner's. Whether Claude activates the style in a new folder and whether workspace trust gates it is fact R28, not yet checked on a real Claude.
- **Sessions.** Chats and terminals in a chat project share its folder on the branch checked out there (`main` unless someone switched it). Separate branch and separate directory default off there. Asking for either, for a `branch`, for a `join_worktree` other than the folder itself or for a `base_branch` other than the folder's own branch is 400 `chat_project_shared`, and a folder on no branch is 409 `chat_folder_off_branch`, both before any branch or directory exists. Internal command terminals take the same check. The first message goes as the launch prompt on its own, with neither the onboarding preamble nor the concurrent-worktree note (§4).
- **Attachments.** `uploads/` is not git-excluded in a chat project, so attachments stay visible in `git status` and in search, and attachment replies carry no `uploads_tracked`.
- **Remote.** Remote leases cannot create chat projects or change `chatProjectsRoot`: the connector has no row for the route, and profile access refuses both. The project list carries `kind` to remote devices too.
- **Browser (chat mode C32).** On local and SSH hosts with application 28.55 or later the dashboard offers "New chat project" (name, folder, abbreviation, colour). The folder field starts at the profile's `chatProjectsRoot` or `~/puddle-chats` and is sent as `parent` only when it was edited. An empty pane of a chat project shows the project's home (`web/features/chat/projects/`): its non-archived sessions newest first by `last_activity_at`, falling back to `updated_at`, a search that matches every word in the title or `agent_title` ignoring case, New chat, Instructions (the folder's `CLAUDE.md` in an editor tab) and the shared session menu, so rename and archive use the existing routes. The new-session dialogue for a chat project offers only the account (or terminal), sends `separate_branch` and `separate_worktree` as false and never sends `base_branch`, `branch` or `join_worktree`. A new agent chat there opens in the chat view. Archiving only hides a chat: no transcript is removed and unarchiving brings back its whole history. The local phone layout shows no project home.

### Conversation history in the profile folder

A profile's conversations live in its own folder (memory and history M4 and M5). Agent transcripts
sit in its transcript store, `profiles/<id>/sessions/`. Imported Claude app chats sit in its archive,
`profiles/<id>/history/claude-app/`: the manifest, one chat file per chat, recovered artifacts and
one report per import under `reports/`. A chat title longer than 1,000 characters is cut in the
front matter, the heading, the list and the header, marked as cut, and kept whole in the chat file
under `## Full title`. An upload is staged under `history/imports/<id>/` and the
staging is removed when its import ends, whatever the ending. A staged import whose upload has
staged no byte for six hours expires and its folder goes with the next sweep. The bound is idle
time, refreshed by every chunk, so an upload that streams for longer is never expired. The archive
list's sweep of staging a crash left is held as one of the profile's reads, so profile deletion
waits for it, and no sweep removes the folder of an import that exists when it comes to it. Every folder is mode 0700 and a link
at any level is refused.

- **Imports (28.77).** Local and SSH only, through the routes in §6. An import writes its manifest
  every 1,000 changed chats or 256 MiB written, and names each chat in `manifest.pending` before it
  commits the chat's file, so an import that ends early loses at most one batch from the manifest
  and the next list or import reads those chats again. A chat whose line cannot be appended is
  still written, and the manifest is written right after it. Something other than a regular file
  at `manifest.pending` is never written to or deleted: every chat is read again, and once a
  manifest write records them it is kept beside as `manifest.pending.unsafe-<yyyymmdd>-<n>`. An
  import that finds it does this before writing any chat, and one that meets it later ends with
  `history_path_unsafe` at that chat. The daemon builds its history
  workers and import coordinator once at startup and starts nothing then: no thread, timer or
  folder until an upload arrives. At most two history worker threads live at once across every
  profile (`HISTORY_WORKER_THREADS`): another profile's request waits for one inside its bounded
  queue and the read's two second wait, and an idle thread of another profile closes early to
  make room. A running task is never ended for it. An import may hold at most one of the two
  threads, so another profile's list or page always finds one: while one profile imports, a second
  profile's import waits for a thread and shows phase `reading`. One import per profile runs at a time. A host maintenance pause
  stops new uploads, ends running uploads at once and running imports at their next message or
  write, and waits for their staging to go, in the first pause phase beside request admission.
  A cancel, a pause, shutdown and profile deletion all stop an import inside the chat being
  written: the chat's temp file is removed and the chat is not written, so the next import writes
  it. The worst case is one message read and one render write, then the temp file and staging
  removal (a pause inside a 200 MiB chat settled in about 0.3 seconds in the test). Profile deletion
  starts the worker's drain with the cancel, so a worker that does not stop is terminated at the
  20 second deadline, the last resort.
  Only the update pause includes imports: release collection's pause leaves them running.
  Shutdown starts closing imports and every history worker as it closes request admission, and
  waits for them only just before admission drains: the runtime launcher has closed by then, and
  application writers are released after.
- **Reading (28.78).** Local and SSH only, through the archive routes in §6. The chat list and an
  offsets rebuild run in the profile's history worker. A read waits at most two seconds for a
  worker an import holds, then answers `history_busy` and is withdrawn. Page, block and artifact
  reads run on the daemon's thread through one guarded text reader
  (`history/archive/text-reader.ts`): each folder from the profiles folder down and the file are
  checked with lstat, the real path must be the expected one, and the open handle must keep the
  same device and inode, so a symbolic link or junction anywhere is refused without naming a path
  (a hard link cannot be told from the file). Reads
  are 64 KiB chunks, at most 8 MiB a call. A message is found at its `.offsets` record and its
  marker line must match the record's number and uuid, and the record must end at the file's end
  or right before the next message's marker line, else the offsets are rebuilt once in the
  worker. An import that cannot write a chat's new offsets removes the old ones. Messages are split into parts by the writer's own fence rules only. The block route
  serves a fence's raw bytes and prose with the archive's escape removed line by line (decided
  from each line's start, read from the file only when the bytes in hand cut it), and the client joins ranges before decoding. Text inside JSON is cut at a
  character boundary. List, page and block reads hold request admission, so the update pause
  drains them. An artifact download streams after its request has returned, so it does not
  hold admission: it holds only its file, until it ends. Superseded copies are counted but never
  read. Each artifacts folder holds `.puddle-source`, the source digest of the chat version it was
  recovered from, and the chat's front matter says how many artifact files it has
  (`artifact_files`). An artifact is served only when the folder's mark matches the chat's digest,
  checked again once the file is open. A folder an import could not move or put back is refused
  with 409 `artifacts_held`, never served as the newer chat's, and is counted as `held` in the
  report. The unmarked folder of a chat written before archive format 2 is refused the same way
  until the next import writes it again. Nothing in it is removed: it keeps its name, a superseded name, or an aside name that
  the end of the import or the next import's start puts back. The next import writes the chat's
  artifacts again even when the chat is unchanged.
- **Search index (M8b).** A cache of the transcripts' and the archive's text in
  `profiles/<id>/history/index/index.sqlite`, kept by the profile's history worker. It is built only
  inside a demand window: a demand (the search of M9) opens one for 120 seconds, or moves the end
  of the open one, and nothing else starts index work. The daemon builds the index service at
  startup and starts nothing then: no thread, timer or folder until the first demand, and none for
  a profile that does not exist or is being deleted. A window's pass opens the index, hands it the
  catalogue's chat sources in pages read on the daemon's thread, checks the transcripts of the 64
  placements most recently active in the last 24 hours, hands it the archive's chats, then catches
  up whatever still waits, newest first. Every file check runs in the worker. The first window
  after the daemon starts checks every source once; later ones check only conversations whose
  catalogue updated time moved and those recent placements, so a line written a few seconds before
  a search is found by it although the catalogue lags behind. A demand in an open window starts
  another pass when the last one began at least 10 seconds before. The work goes one slice at a
  time (at most 4,096 lines or 8 MiB), the next sent only after the last settled, so a read queued
  for the same worker waits for at most the slice already running, and another profile's read
  finds a thread within one slice. A slice queued behind a running import waits without failing.
  When the window closes, the running slice finishes, the index is closed and the thread given
  up, so nothing is left: a later window resumes each source where it stopped. Its coverage is
  counts and fixed words only (sources known and caught up, whether it is building, and why it
  stopped: caught up, window closed, index full at 2 GiB, storage floor, paused). A host update
  pause cancels the running slice, after the imports in the same pause phase. Its drain then waits
  for each thread that may hold the index to finish its other work (an import the pause cancels, a
  read the pause awaits) and end, which closes the file, so no index file is open through the
  pause. The drain's deadline bounds that wait, and the release starts nothing. Release collection's pause leaves a build running. Shutdown begins ending every
  window beside the imports' close, and waits for it just before admission drains.
- **Past-chat search (M9a, application 28.79).** `GET /api/profiles/:id/history/search` (§6) is
  local/SSH only, like the archive. A search first asks for a window. With none open and none
  possible (paused, closing, the profile being deleted) it answers 503 `history_busy` and the
  worker is never asked, so the index is never opened outside a window. Every index statement and
  every file read runs in the worker: the expression comes from the index's own tokenizer (a TEMP
  FTS5 table read back through `fts5vocab`), so no fold of Puddle's own ever disagrees with what
  was indexed, and every word typed is a quoted phrase, never query syntax. A last token of four
  characters or more is probed twice, as the whole word and then by its first three characters,
  which the prefix index serves, and each kept row is then checked against the strict prefix. No
  vocabulary of the index is read: that reads every document of each word it lists. FTS5's own
  AND walks its terms' lists until they meet in a row, out of reach of the clock, so it runs only
  when one term is in at most 10,000 rows (each term is counted first, up to that bound).
  Otherwise each term is read alone inside rowid windows, newest first, with the window's bounds
  bound as integers (FTS5 ignores a rowid bound bound as a REAL). `bm25` runs only on a match set
  the probe saw end at 20,000 rows or fewer, never after windows. The clock is looked at every 64
  rows of every probe statement. Every hit is read back from its
  place and checked again on a TEMP table before it is shown. A line that no longer holds the text
  marks its source for a fresh read, and the search asks for a pass at once. The daemon's thread
  only admits (two handed to the worker per profile, eight waiting), reads the project's
  conversation ids and chooses each chat's placement in one statement. The `history-index` event
  carries the same coverage to local and SSH subscribers, at most once a second while a pass runs
  and always when a window ends. A host update pause refuses new searches, answers waiting ones
  503 and drains running ones before the index's own pause. Shutdown closes searches beside the
  index's windows.
- **Past-chat links (M9b, application 28.80).** `GET /api/profiles/:id/history/resolve` and
  `GET /api/profiles/:id/history/conversations/:agent/:ref/transcript` (§6) are local/SSH only, like
  search. A resolve reads its own database on the daemon's thread and reads the index only through
  the worker's `history-index-lookup`, inside a demand window. It never sends index slices of its
  own: `HistoryIndexService.prioritise` asks the window's builder to catch that one source up
  before the pass's next slice, with the pass's sweep and accounts, so a resolve never marks a
  source gone or overwrites the recorded accounts. A priority served with no pass running is not a
  build: the coverage keeps the building flag and stop reason the last pass left, through a
  window end too. A lookup that finds every line of the record
  positively changed marks the source reset, and the priority rebuilds it, so a rewritten
  transcript resolves on the first click. Resolves take their own slots (one running, four
  waiting), never a search's. The conversation page locates its file with the index's strict
  checks, on the daemon's thread with asynchronous calls only, and needs no worker. Both join the
  search service's pause, close and profile deletion: a deleted profile's resolves end with
  `host_maintenance`, a pause's with `history_busy`.
- **Deleting a profile.** The deletion removes the transcript store and the archive with the rest of
  the profile folder, so a profile holding either is refused with 409 `profile_has_history` until
  the owner confirms with `history=delete`. Settings shows the counts in one line in the same
  dialog. With the confirmation the daemon ends the profile's archive reads (new ones answer 503
  `host_maintenance`, a read waiting for the worker is withdrawn, artifact downloads are ended
  and their files closed, and reads in flight are awaited), ends its searches the same way,
  ends the search index's window
  (its running slice is cancelled and no demand opens another until the deletion ends), cancels
  the profile's import and waits for it, drains the profile's history worker, which closes the
  index file, then deletes the rows and the folder. A
  history import that is staged, uploading or running counts as history too (`importing`), and
  no upload can start while the counts are read. The folder is first renamed to its sibling
  `profiles/.deleting-<16 hex>-<id>`, one atomic step that makes no new folder, so a full disk does
  not stop a deletion meant to free space. When the rename fails (on Windows, a file held open in
  it) the deletion is refused with 409 `profile_folder_busy`, or 507 `storage_full` for a full disk,
  and nothing has changed. When the row deletion fails after the move, the folder is put back. If
  that fails too, the reply is 500 `profile_folder_stranded` with the profile still there, and the
  next profile deletion puts the folder back before it counts anything. On Windows
  the conversation catalogue's watchers are paused for the rename and the row deletion. Then the
  rows go, then the renamed folder is removed by a bounded asynchronous walk with retries, so the
  daemon keeps answering. Shutdown and a host update pause stop the walk, so their drain is never
  held by it, while release collection's routine pause does not. Deletions run their steps up to
  the row deletion one at a time. Files that stay make the reply 200 `{files_left: true}`, which the
  dialog says in plain words. The leftover is never listed or counted as a profile. The next
  profile deletion removes up to 16 earlier leftovers of deleted profiles, and a host purge counts and deletes them
  with `profiles/`. There is no work at boot. The counts are cheap: the
  catalogue's row count, or at 0 a bounded walk of the transcript store, and the manifest header's
  chat count, or, when it is missing, unreadable or 0 or an ended import left `manifest.pending`
  beside it, a bounded count of chat file names. A walk that stops at its bound makes the
  counts a floor, and the message and the dialog say "at least". A FIFO or other special file
  where the manifest goes is never opened, nor is a link or other entry where the archive folder
  goes: the archive counts as at least one chat, as a floor,
  so the deletion still asks, and so does a manifest that is there but would not open. Every
  archive file read by name (the manifest, offsets, chat files, front matter and reports) has its
  type checked before the open and again on the handle. Only its type makes a file unsafe: a
  passing fault on opening it (`EACCES`, `EMFILE`, a sharing violation on Windows) fails that read,
  so a healthy manifest is never set aside as corrupt and rebuilt.
- **Purging a host.** The purge review names how many agent conversations and archived Claude app
  chats the purge deletes, counted from the profile folders' files without opening the database.
  Only a 28.77 host is asked. The counts say "at least" when more than 256 profile folders were
  there or a profile's walk stopped at its bound. A profile deletion's leftover folder is counted
  too, never as a profile. The deletion itself is the purge's existing deletion of `profiles/`.
- **Browser (M7).** Code in `web/features/past-chats/archive/`. On a local or SSH host with
  application 28.78 the dashboard shows a "Claude app chats" tile that opens `/archive`, and
  `/archive/:uuid` opens one chat read-only. Both routes are lazy, live inside the shell and are
  hidden on a remote transport. The import entry is the archive page's Import button, which also
  needs 28.77. The list shows the daemon's order and pages of 200 rows and is never sorted again in
  the browser. At most three pages are held, so the DOM stays bounded at any length. The title
  filter is sent as `q` 250 ms after typing stops, an earlier request is aborted, and the line says
  how many chats match beside the total. A rebuilt manifest is said in one line. The list reloads
  on `history-changed` only while the page is mounted, and a 503 shows one plain line with Retry.
  The import dialog opens at once, before the account list answers, and asks for one of the
  profile's accounts (empty and required) and the export's parts. It sends one multipart upload
  with `account_id` first and every part after it, shows upload progress, then one progress line
  from `history-import` events, and the report in plain words: counts, warnings, artifacts, and
  skipped or unread chats grouped by reason with a count and one sentence a reason, saying when a
  list was cut. Every refusal code has its own sentence. A lost reply, or any failure that is not a
  refusal the host sent (a cut or malformed 202 body included), is followed by one `GET` of the
  profile's imports, never a second upload. That look follows a running import, or an import that
  ended since the upload began. An import that had already ended before the upload is never shown
  as its result, and when no earlier look said which import ended last, the dialog says it cannot
  tell. Closing the dialog, leaving the page or reloading never cancels an import, only Cancel does
  (one `DELETE`). Cancel during the upload aborts it and says "Checking with the host" until the
  look answers: "Nothing was imported" only when the look finds no new import, a running import
  for the same account gets the one `DELETE`, and a failed look says Puddle could not confirm and
  offers Look again. A reload during an upload
  ends that upload in the browser, and the dialog then shows what the daemon holds. Nothing polls:
  the dialog listens to events only while it is mounted or an upload is in flight. The viewer
  pages forward with `from` and back with `before`, keeps at most 600 messages in the DOM and
  holds the reading position when a page is added or dropped. A message number in router state
  (never the URL) opens the chat at that message, once, and gives it the chat reveal's highlight
  (§8, "Chat reveal"). Try again and a read after a changed chat do not highlight it again. A number past the chat's end (a reference
  from before a re-import made the chat shorter) opens its last page and says so below the
  messages, and "This chat has no messages" is said only for a chat of none. Retry after a failed
  open asks again for the message the open asked for. Prose renders through the chat's Markdown
  with raw HTML, images and non-http links off, and with Mermaid and maths kept as their source
  in a code block, never drawn or typeset. Thinking, tool calls, tool results and other parts
  start closed in a disclosure. A cut part says how much it shows and offers Show all, which reads
  the rest in ranges of at most 256 KiB, joins the bytes and decodes them once, can be cancelled
  and stops on unmount. Every range must carry the `x-puddle-part` kind of the part it was asked
  for, or the read stops and offers to reload the chat, so ranges of two versions of a chat file
  are never joined. While a chat is open the viewer listens for `history-changed` for its profile:
  then Show all and downloads read no further range, and a line offers Reload. A plain part above
  8 MiB, or a prose part above 1 MiB, is shown to that cap with a line saying so and a download of
  the whole part. Prose is rendered a piece of about 16 KiB a frame, split only at blank lines
  outside fences, with a line counting the pieces while any remain, and a long plain part is laid
  out in runs of 400 lines the browser skips while off screen, so Show all causes no long task. A
  failed download or link open says so in a line, with Retry beside a download. A message with
  further parts offers "Show more of this message".
  The links and artifacts table sits in a closed disclosure. Links open through the shared link
  opener only for http and https, recovered artifacts download, and 409 `artifacts_held` says the
  files are held and offers Import. A chat that changed under the reader is loaded again once,
  then the page says so. A desktop window that reloads on an archive route stays there with no
  toast. An app restart opens the dashboard, because the desktop's persisted route format knows
  only `/`, projects and settings.

### Workspace and inline motion

Project-scoped layout changes, saved-layout changes, project/profile layout mode changes and
dashboard/workspace navigation and the full-screen profile picker cross-fade
outgoing and incoming content together,
using the modals’ fade and gentle growth over 180 ms. Dialogues, popovers, menus, selects and
tooltips themselves appear in 90 ms and leave in 60 ms (`components/ui/overlay-timing.ts`), and a
dialogue’s dimmed backdrop carries no backdrop filter. Outgoing layers are inert,
short-lived visual copies; live editor models and terminal portals retain their
existing lifetimes. Copies never mount browsing contexts, media or interactive
controls. New tabs and their viewing areas fade in; replacing the content of an
existing italic preview slot stays immediate. Activating an existing tab or focusing
another pane is immediate, including across projects in a profile-wide layout.
Closing the active tab retains the content cross-fade to the remaining tab or empty pane.
File-tree Up/Down previews the selected file without moving keyboard focus;
Enter pins it, Space previews it,
and modified/range selection does not open files. Directories retain their
expand/collapse behaviour.

Both session sidebar modes retain inactive project rows inside a height/opacity
accordion, excluding folded rows from focus, selection ranges and drag batches.
Tab fills and hover controls clip to the pane’s rounded edge; the island outline
is painted above them. Native file/session drops and tab drags unfurl the live
destination from the source row/chip, while whole-pane moves and their neighbours
settle into their new geometry. These animations do not change drop semantics.
Opening/closing the dashboard terminal, Scratchpad creation/editing and Layouts
creation cross-fade their content
while animating actual height, so following controls slide continuously. Reversals
start from the current height. Client or OS reduced motion disables decorative
work and cancels active animations; timers and snapshots are cleaned up.

### Settings

Right-clicking the header host/profile identity opens shared Rename and Change
colour actions. Renaming uses the existing inline editor and store; colour
choices use the same preset/custom picker as Settings and project menus. The host
menu also opens Settings → Host at its Updates section. Ordinary host navigation
and profile-panel clicks retain their existing behaviour.

Host appearance is stored in the connected daemon's profile settings (`hostIcon`,
`hostColour`), so each (host, profile) pair has an independent identity. These keys
are excluded from Settings Sync exports and imports. Host settings offer 63 curated
playful icons, distinct from the 63 profile icons, plus a default server glyph
and the shared theme-aware colour palette. Profile colour, project colour and host accent also
accept a custom six-digit hex colour, selected with the system colour picker
seeded from the current choice (custom host accents require protocol 26.5;
custom project colours require 26.6). All three use one shared picker: presets
remain available alongside the custom option, and the default swatch uses a
fixed neutral grey independent of host accents. Project custom colours carry
through cards, the command field, expanded/collapsed sidebars and mobile labels.
Generated host palettes retain readable text and selection contrast for arbitrary
colours. Host accents change palette values, never the relationships between UI
surfaces: pane frames and tab strips share the sidebar's `--bg-surface` through
the default `--bg-pane` alias, which host palettes never override. Nested trays
use `--bg-tray`. Editor/terminal reading
surfaces and active tabs retain the default `--bg-base` (white in light mode,
deep navy in dark mode). The default theme retains its original surface colours.
Preset and custom accents blend island, elevated and tray backgrounds one-third
of the way from their original theme colours to the full accent tint, with nested islands
one further step from the reading surface. A neutral foundation retains depth
even for white or black custom accents. Accent borders are darker than every
surface in light mode and lighter in dark mode, maintaining at least 1.5:1
contrast against reading, island and nested backgrounds. Default borders stay
unchanged. Accented form fields and inactive switches use the lighter file-hover
fill, with a subtle deeper fill on interaction; checked switches retain the action
fill. Default controls stay unchanged. There is no separate pane/tab contrast adjustment.
Compact Icon and Accent rows sit below
the display name, without a separate section or preview card. A chosen accent
rebuilds the entire chrome palette: text hierarchy, surfaces, borders, controls,
links, focus rings and persistent selections. File/session selections use a softer
fill. Neutral ink updates with the palette while reading backgrounds remain theme-owned;
syntax and ANSI hues, semantic status colours, explicit project/profile colours,
brand/file artwork and document colours remain independent. Palette changes notify
the existing editor/terminal theme subscribers using resolved hex colours.
The desktop shell caches the last viewed profile's host name, colour and a bounded
outline-glyph snapshot per connection target in `desktop-host-identities.json`.
New Puddle Window uses this presentation even while a host is offline, retaining
the original SSH target for connection and a tooltip; unknown hosts fall back to
the target and server glyph. Only the registered frontend's main frame can update
its own target's entry. The cache contains no credentials or connection authority.
Hold ⌘⌥/ on macOS or Ctrl+Alt+/ on Windows/Linux to blur the existing workspace
and overlay the chosen host glyph above its name in large centred type, enclosed
in a rounded outline with no fill. The overlay has no opaque/tinted replacement background, preserves editor focus, and disappears
immediately when any chord key is released or the window loses focus/visibility.
Key repeat does not toggle it. The binding is customisable in Hotkeys; entrance
motion respects reduced motion and dismissal has no exit animation.
Without a chosen accent the original theme returns, including gold navigation
selection. The palette is cleared when leaving the host/profile.
The existing extensible profile-settings API stores these optional fields without a
migration; older clients preserve them without displaying them.

A settings panel, reachable from a gear icon and ⌘K → "Settings". Three scopes, each stored where it belongs:

| scope   | storage                                                    | examples                                                                                                                                                                                                                                                                    |
| ------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| client  | localStorage (per browser)                                 | theme (dark/light/system), cursor package, UI, terminal, and Monaco editor font sizes, terminal scrollback, editor tab size / word wrap (the explicit tab size controls spaces per indent level and disables Monaco's per-file indentation detection)                       |
| profile | `profiles.settings` JSON, via `/api/profiles/:id/settings` | branch prefix, default account & agent, permissions gate, env capture (`captureSessionEnv`), transcript retention floor (`transcriptRetentionDays`), shared agent config (`sharedAgentConfig`), notification preferences, per-kind new-session defaults (`sessionDefaults`) |
| daemon  | `config.json`, via `/api/config`                           | host display name (`displayName`), log size cap, ui_state GC retention, `autoResume` — marked in the UI as affecting all profiles. The port is CLI/config-file territory (`--port`), never shown in the UI                                                                  |

Appearance includes **Show host when returning to the window** (`showHostOnFocus`,
client scope, off by default and included in Appearance sync). Returning to a
focused, visible frontend window or browser tab briefly shows the large host icon
and name. On macOS it appears instantly, holds for 0.4 seconds, then fades out
over 60 ms (or disappears immediately with reduced motion); other platforms retain
the 1.2-second reminder. These two motion options sit below project-based layout
and session visibility in Appearance. Typing, clicking or scrolling dismisses the reminder
without consuming the input or moving focus. Leaving the window clears it;
repeated focus events do not extend it. Mac activation uses a leading-edge
debounce: after the first reminder, focus signals must be quiet for 750 ms before
another return can show it; intervening blur events do not reset that interval,
and no delayed reminder is queued. The fade retains its transparent final frame
until removal. The desktop shell also forwards native
window focus/blur across Mission Control and Spaces; visibility/native activation
does not wait for Chromium’s lagging document-focus flag. Activation clicks and
modifier synchronisation do not instantly dismiss the reminder. Releasing any
shortcut key, including a modifier whose event still carries stale modifier flags,
immediately removes the held overlay. The Mac shell bundles a small Node-API
AppKit shim that forwards app-local Command key-up events to the key window before
NSApplication can swallow them; it uses no global keyboard monitor or permissions.
The native regression check posts real AppKit key-down/up events, since CDP input
bypasses this path. The same compact icon and label styling and borderless overlay, on a
translucent ground with no backdrop filter, appears while holding **⌘⌥/** on macOS or **Ctrl+Alt+/**
elsewhere (`host.peek`, rebindable in Hotkeys). Holding the shortcut takes over
from the timed reminder until key release, Escape or focus loss. Both respect
reduced motion and leave workspace state intact.

Panel sections: **Appearance** (theme, cursor package, font sizes, density); **Profile** (name — also editable by **double-clicking the profile name in the top-bar profile button**, which closes the panel the first click opened, since the name IS its trigger (decision 2026-08-03); editing retains the trigger’s spacing and typography, with the input sized to its current text so neighbouring icons move only as the name grows or shrinks; a name must stay filesystem-safe (it is a directory under `~/.puddle/profiles/`), so an invalid or clashing one is rejected and surfaces as a toast — branch prefix, **icon** — one of a curated set of ~60 lucide glyphs, all statically imported (no lazy chunks), picked from a small grid — and its **colour** — any theme-colour key, mapped to a theme-aware `text-*` token; the chosen glyph AND the profile name beside it recolour wherever the profile appears: the top-bar profile button and the profile picker — default account & agent); **Accounts** (per agent type: login state, add — spawns the login PTY —, remove; per-account "skip permission prompts" toggle, visible only when the gate below is on); **Sessions** (in order: the permission-skip gate, the env-capture toggle (`captureSessionEnv`, §4 Captured session environment), the transcript retention floor in days (`transcriptRetentionDays`, §5), the shared agent config toggle (`sharedAgentConfig`, §5, shown only for hosts on application 28.38 or later), the auto-continue toggle (`autoContinue`, §5, host-local, shown only for hosts on application 28.43 or later), the daemon's agent search path, terminal scrollback, the per-kind new-session defaults (`profileSettings.sessionDefaults`: base branch, separate branch, separate directory — what the new-agent/new-terminal modal OPENS with, every value still editable per session; built-ins when unset: both kinds share the base branch's directory, since 2026-08-03), then the editable launch-text templates of §4 — `profileSettings.onboardingTemplate` / `concurrentTemplate` / `restartTemplate`, plus the auto-continue message `autoContinueTemplate` on hosts with 28.43, whose `invalid_continue_prompt` refusal is shown beside its Save button in a two-line slot reserved below the field, so the field never moves, and cleared on the next edit — then the tab-title template); **Editor** (tab size, word wrap, the editor-link SSH host, and profile compilation defaults selected by language — directly below Sessions; the old combined "Terminal & Editor" section is gone, its `#settings/terminal` deep link resolving to Sessions); **Hotkeys** (rebind the app's global shortcuts — see below); **Notifications** (protocol 22.3 adds session-scoped `agent-notification` events on waiting for input and unrequested agent exits; deliberate stop/archive/delete/shutdown stays quiet. Terminal placements retain shell status and receive notifications only for agents observed in the main PTY: adapter busy/idle patterns report completed turns, and successful process inspection reports child exits without confusing suspension or inspection failures with completion. Codex native app-server turn events drive its status in order with conversation rebinding; regexes remain the fallback. Desktop and mobile workspaces subscribe; older daemons retain status-based waiting notifications. Protocol 22.5 adds optional notification content: the conversation display name (user title, agent title, terminal title, then id prefix; at most 160 characters), a last-output snippet (at most 256 characters), and immutable project/session ids. Exact Codex and Claude conversation readers asynchronously inspect at most 128 KiB of transcript tail for the latest assistant text, excluding reasoning and tool records; other agents and terminal placements use a bounded plain-text tail of the existing terminal emulator. Empty output retains a waiting/exited status message. Preview reads do not enumerate transcript bodies or change terminal geometry. The event captures its original placement before asynchronous work. Native desktop notifications retain validated destinations in the main process, and the shell listens on mount so clicks still navigate after a renderer reload. Each desktop click explicitly activates the destination terminal and its pane, opening a missing tab in the destination project’s layout; it also reactivates a terminal hidden by an editor when the URL already names the same session. Repeated clicks each activate once, without stealing focus back from later file-tab selections. Persistent browser notifications retain their destination for worker restart and closed-tab clicks. Delivery uses: a desktop notification — permission requested by the toggle click, shown even while focused by default (`notifications.when_focused`, protocol 22.2; users can disable delivery during interaction; in the desktop frontend only trusted typing, pasting or pointer presses inside that session’s main terminal count as focused, for five seconds after the latest input. Window focus, an open or visible tab, mouse movement, scrolling and terminal output do not count. Activity elsewhere, leaving the window, hiding or closing the terminal end suppression; sounds retain their independent toggle), clicking it opens the session — plus an optional WebAudio sound and a `(n)` document-title badge counting waiting agents; per-project mute silences both. The toggle defaults to on but the browser prompt needs a user gesture, so the row surfaces the LIVE permission state whenever the toggle is on but delivery cannot happen — unrequested (with an inline request link), blocked, or unsupported — re-read on window focus so a grant made in browser/OS settings is picked up. Electron uses native main-process notifications through bounded, main-frame-only IPC; its preload bridge never implies OS permission. Protocol 24.1 adds an optional bounded desktop notification subtitle. Every desktop platform displays the host label and project name first (`host · project`), then the session title, then the output preview or waiting/exited message. macOS uses the native title/subtitle/body fields. Windows uses three escaped text blocks in a ToastGeneric payload, retaining silent delivery and exact click navigation. Linux places the session on the first body line above the preview; the desktop environment controls wrapping and styling. The host label follows its custom display name, falling back to hostname. The renderer capability-detects `notificationSubtitles`; older shells retain their session-title/body layout. Web/mobile notifications use `[ABBRV] Session title` as their single title field and retain the preview in the body, for both live delivery and encrypted background push. `ABBRV` follows the saved project abbreviation or the project rail’s uppercase first-five-character fallback; the complete title remains bounded to 160 characters. Generic notification tests and pushes without an available preview retain their generic title. Settings offers a test and shows native failure details or unconfirmed delivery. An explicit macOS `UNErrorDomain` code 1 adds instructions to enable Allow notifications in System Settings → Notifications → Puddle and explains that a missing Puddle entry may require a build with a valid app signature; the native detail is retained within the existing 512-character limit. Other native errors remain unchanged, and a successful retry replaces the earlier failure. Browser delivery prefers a notification-only service worker (required by mobile browsers); it never caches content or intercepts requests. Constructor and service-worker failures are surfaced. This live event path needs a connected browser; the remote app’s separate per-device Web Push opt-in handles closed/background delivery (§6). macOS delivery requires app signing and system approval; the Gatekeeper quarantine override does not grant notification permission. Delivery looks the session up across the query caches and falls back to fetching the all-sessions list when absent — a tab parked on the dashboard holds no session cache and must not silently drop notifications); **Projects** (per repo: base branch — empty follows the clone’s current branch for each new agent/terminal — fetch policy, onboarding notes; standing setup rules, freely editable); **Host** (daemon scope, incl. `fetchIntervalMinutes` and the host display name — also editable by **double-clicking the host label in the top bar**, where clearing it (or typing the real hostname back) unsets `displayName` so the label falls back to the hostname rather than storing it twice); **Remote & Sync** (host remote-access controls, then the "Sync locally" mirror, one shared what-to-sync checklist, one-click export-and-copy, then paste-import — see below).

**Permission prompts are ON by default, everywhere.** Spawning an agent with prompts skipped (e.g. `--dangerously-skip-permissions`) requires deliberate, layered opt-in:

1. The profile's `allowSkipPermissions` gate (Settings → Sessions) is **off** by default. Enabling it shows a warning dialogue that spells out what an unattended, prompt-free agent can do, and requires typing the profile name to confirm. That confirmation is also the human consent for the agent's _own_ skip disclaimer: on gate-open the daemon calls `adapter.acceptSkipPermissions` for each of the profile's skip-capable accounts (for Claude Code, recording `bypassPermissionsModeAccepted` in the account's `.claude.json`) — otherwise Claude 2.1.x silently downgrades `--dangerously-skip-permissions` to normal prompts, since its disclaimer is only acceptable interactively and a puddle PTY is not. Verified against Claude Code 2.1.210.
2. With the gate on, individual accounts can opt in (`skip_permissions_default`), and only then does the new-session modal show a per-session skip toggle. Opting an account in also records the agent's skip acceptance for that account (as gate-open does for the profile's existing accounts), so an account added after the gate was already open still skips correctly.
3. The daemon enforces the gate server-side: `skip_permissions: true` against a closed gate is rejected — there is no CLI, API, or UI bypass.
4. **Re-evaluated on every spawn-like action.** The effective flag for any launch — create, resume, migrate, or hand-off — is `requested ∧ profile gate ∧ target account opt-in`, evaluated at that moment. A session that ran without prompts does not carry the flag through a resume after the gate was closed, and a migration or hand-off never inherits it onto an account that hasn't opted in; the session continues with prompts on (and says so in the terminal). That notice is shown only when it is true: an agent whose resume restores the permissions its conversation saved (Codex 0.154+, `adapter.promptsRestoreRefusal`) has such a resume of a saved conversation refused with `409 skip_downgrade_unsupported` and a plain reason before anything is stopped or written, and the session stays as it was (K25). A gate that closes after that check, while the resume is under way, refuses it too. A resume that starts a new conversation is not refused. A switch by hand to an account that would ask is refused the same way, before the source stops, and the migration dialog says which: prompts return, or, from 28.76, the switch is refused and is not offered (§5, "Permission prompts in the migration dialog"). An automatic switch never moves such a session to an account that would ask (§5, Auto-continue).

Turning the gate off later immediately hides the toggles; already-running sessions are unaffected but are badged so it's visible which live sessions are running without prompts.

### Hotkeys

The command palette excludes archived projects and lists projects in the sidebar's saved `profileSettings.projectOrder`, with the same newest-first fallback for projects without a saved position.

The app's **global** keyboard shortcuts are a customisable registry (Settings → Hotkeys), stored per profile in `profileSettings.hotkeys` (action-id → a canonical binding string like `shift+meta+KeyE` — modifiers in the fixed order `ctrl`,`alt`,`shift`,`meta`, which the dispatcher compares by equality, so an out-of-order default silently never fires; absent = the built-in default). One module (`lib/navigation/hotkeys.ts`) owns the action list, binding format, and a runtime handler registry; components register a handler for their action on mount, and a single global dispatcher (`HotkeysHost`, mounted in the shell) turns a keydown into the matching action. When Monaco has focus, the shell captures app-global shortcuts before the event reaches the editor — Monaco uses ⌘K as a chord prefix and otherwise swallows it before a bubbling listener — while editor-owned actions still reach Monaco. **Scope is the global/layout actions only** — command palette, close tab, reopen last closed tab, new untitled file (the keyboard route to the strip's blank-tail double-click, §8 — a fresh draft in the focused pane), next/previous tab in the focused pane (strip order, wrapping at both ends, and NOT deferred in a terminal — switching away from the terminal you are typing in is the point), switch the focused agent tab between chat and terminal (§8, also not deferred in a terminal), close window, toggle left/right sidebar, open a left navigator (Files/Search/Changes/Worktrees), new agent, new terminal, toggle Scratchpad, toggle Layouts, plus the two editor actions (save, word wrap) which are bound inside Monaco from the same registry. **Project switching** uses ⌘0 for the first non-archived project through ⌘9 for the tenth, in the current profile’s homescreen/sidebar drag order (new projects retain the same newest-first ordering). These ten shell-owned actions work on the dashboard and in workspaces, respect per-profile rebinding and terminal shortcut policy, and do nothing for an empty slot. The command palette shows each project’s current binding. Browser chrome may reserve these combinations; desktop Reset Zoom moves to ⌥⌘0 so plain ⌘0 reaches project navigation. **Reopen last closed tab** (decision 2026-08-03) pops a per-window, in-memory stack of closures — each remembering the pane and the position in that pane's strip — and puts the tab back through the same `center`-drop path a drag takes, so it returns permanent and focused; a pane that has since collapsed sends it to the focused pane instead, and a tab whose session has been archived or deleted is dropped from the stack rather than resurrected. The stack is keyed by layout scope, so it reopens within the profile-wide surface or within that project's own layout, never across the two (§11 reload semantics). Untitled drafts are excluded: closing one deletes it. **Close window** is a shell action (it works on the dashboard too): the desktop shell closes the window over the preload bridge, since a renderer cannot close a window it did not open. **Filetree navigation and terminal line-edits stay fixed** (conventional, context-scoped). The settings panel records a keystroke per action, resets to default, and flags **conflicts** (two actions sharing a binding). Browser-reserved combos (⌘W, ⌘T, …) are bindable without warnings — a web tab simply can't intercept them, which users can discover for themselves (decision 2026-08-03, retiring the earlier reserved-combo flagging). An action may be flagged `deferInTerminal` to yield to a focused terminal that uses the key itself. A handler may also register a condition saying whether it has anything to act on now. While it answers no, the dispatcher and the terminal treat the action as unregistered, so the key reaches whatever holds focus instead of being swallowed. AltGr typing a character is never a shortcut: Windows reports AltGr as Ctrl+Alt, so a keydown with the `AltGraph` modifier state whose character differs from the key's own (Polish AltGr+C is ć) maps to no binding, while an AltGr chord on a key the layout leaves empty still does. **App shortcuts win inside terminals** (`profileSettings.terminalAppShortcuts`, 14.2 — a switch atop Settings → Hotkeys, living with the bindings it governs; default ON, 2026-08-06): xterm consumes chords it can encode before they bubble to the dispatcher — ⌃⇥/⌃⇧⇥ tab cycling died inside a focused terminal — so the terminal's key handler yields any chord bound to a registered, non-`deferInTerminal`, non-editor action (returning it unhandled, so it bubbles to `HotkeysHost`). Off, the terminal receives every key it can handle and only chords xterm ignores reach the app. Per profile, like the hotkey overrides themselves: which keys your muscle memory owns is a fact about you, not the browser you happen to be in. **Every place that NAMES a shortcut in UI copy reads the live binding**, never the default: the top bar's command field, an empty pane's palette button, the empty session list and empty dashboard, and the draft-save prompts all resolve through `useHotkeyLabel(actionId)`, so a rebind is honest across the whole UI at once. The fixed keys (filetree ops, terminal line-edits) still spell themselves literally, since nothing can rebind them. Defaults (Mac): ⌘K palette · ⌃⌥W close tab · ⌃⌥T reopen closed tab · ⌃⌥N new untitled file · ⌃⌥] / ⌃⌥[ next / previous tab · ⌃⌥C chat or terminal · ⌘W close window · ⌥⌘, / ⌥⌘. left/right sidebar · ⌘S save · ⌥Z wrap · ⌥⌘E/F/V/B Files/Search/Changes/Worktrees · ⌃⌥\` new agent · ⌃\` new terminal · ⌥⌘S Scratchpad · ⌥⌘L Layouts. **Two default sets** (decision 2026-08-03): those web defaults dodge browser-chrome combos; the DESKTOP shell (detected by the preload bridge) forks the ones where a native gesture is more intuitive — **⌘W** close tab, **⇧⌘W** close window, **⇧⌘T** reopen closed tab, **⌃⇥** / **⌃⇧⇥** next / previous tab (the universal tabbed-app gesture, which a browser tab can never see because the chrome switches its own tabs), **⌘B** / **⇧⌘B** left / right sidebar, **⌘T** new agent, **⌘N** new untitled file (the shell's New Window menu item yields the key, moving to ⇧⌘N) — via each action's optional `desktopBinding`. The sidebar pair is deliberately ⌘B and ⇧⌘B rather than VSCode's own secondary-sidebar ⌥⌘B: that combination is Open Worktrees here, and a pair the eye reads as one gesture beats matching a foreign app key-for-key (decision 2026-08-03). A browser keeps ⇧⌘B for its bookmarks bar, which is why only the desktop default forks. Its File → Close Window keeps the ⇧⌘W glyph but sets `registerAccelerator: false`, so the key reaches the renderer and a rebind genuinely moves the shortcut (clicking the item still closes); plain ⌘W likewise reaches the renderer, where it closes a tab. Only the defaults fork: `profileSettings.hotkeys` overrides apply in both shells, and the settings panel shows and resets to the set the current window runs.

### Remote & Sync

Remote access and profile sync share the final settings sidebar entry, `#settings/remote-sync`, in the former Sync position. Legacy `#settings/remote` and `#settings/sync` links open that same section. Each group retains its own heading and host/profile scope. Remote status updates every five seconds without dimming controls, changing button labels, or disturbing drafts/focus. Explicit actions wait for any current status read before dispatch; periodic, focus and reconnect refreshes pause during mutations.

Settings → Remote & Sync moves a profile's **machine-agnostic** settings between machines. It spans the per-browser client settings, the theme preference, the profile's settings JSON (including `captureSessionEnv`, `transcriptRetentionDays`, `sharedAgentConfig`, `autoContinueTemplate` and the desktop/sound notification toggles — never `muted_projects`, whose project ids are host-local: they are stripped on export and preserved through import), a few profile columns (branch prefix, icon, colour), and the profile's **profile-scoped Scratchpad entries**, grouped for one shared checklist — **Appearance · Profile · Sessions · Editor · Hotkeys · Notifications · Scratchpad**, mirroring the settings sidebar's tab order (`lib/settings/settings-sync-manifest.ts` is the single definition; every sync path routes through it). It deliberately excludes anything that can't map onto another machine: accounts, repositories, project order, default account, the auto-continue toggle (`autoContinue`, which acts on this host's accounts), the daemon's agent search path, worktree paths, project-scoped scratchpad entries, and compilation commands whose executable paths belong to the connected host.

Two carriers:

- **The string**: **Export is above import** and takes one click — it builds the string from the checklist, shows it, and copies it to the clipboard immediately (no separate copy step). Import follows it and updates only the fields the pasted string carries, routed back to their stores. The codec (`lib/settings/settings-sync.ts`): `JSON → gzip → base64 → append the gzip bytes' CRC-32 → a random Caesar shift over a fixed alphabet`. gzip+base64 always begins with `H`, so the decoder maps the received first character back to `H` to recover the shift (no marker needed), then verifies the CRC before applying — a jumbled blob that round-trips exactly and rejects a corrupted paste.
- **Sync locally** (default ON since 2026-08-03 — a profile with no stored entry syncs every group until toggled off; the first export pass persists the entry): mirrors the selected groups through the frontend's machine-shared store (`GET/PUT /frontend/local-sync` → `~/.puddle/local-sync.json` on the CLIENT machine — §10), keyed by **profile name**, so every puddle window on the box follows — across UI ports (separate localStorage origins, which is why plain localStorage cannot do this) and across daemons. While enabled, the checklist governs **both directions**: a window applies the store's doc on load/focus and mirrors its own changes back out (`use-local-sync-engine.ts`; the import pass runs first and the export pass waits out its in-flight patches, so the two never fight). A key one host refuses for itself (a continue message a Windows host's launch cannot carry, `lib/settings/host-refusals.ts`) does not drop the rest of the import: the other keys are sent again without it, and the window keeps the store's value for that key on export until its own value changes, so it never writes its old value back over another host's edit. A paste-import names the refusal in a toast and applies the rest. Embedded frontends without a local store hide the option; Vite uses the same authenticated store.

**Scratchpad sync never overrides.** In both carriers, imported entries are ADDED unless an existing profile-scoped entry is exactly identical in title, body, tags (order included), and agent association — then the duplicate is skipped; any difference keeps both copies. Ids, positions, and timestamps never travel.

### Scratchpad

Each profile owns an editable Scratchpad — a bank of reusable prompts and free-form notes ("write tests for what you just changed, then run them", "summarise the diff against base as a PR description", review checklists, house style rules, or just a note to self). It is a **top-bar popover** — its trigger sits between Settings and the profile button, and it opens a floating, scrollable panel anchored under it (the profile panel's pattern), never taking centre stage. It works from the dashboard too (profile-wide entries only there); inside a project it also lists that project's entries and can insert into the workspace's focused terminal.

- **Scope is a hard filter** (deviation from the earlier prompt-bank design, where the project was only a ranking hint). Every entry is either **project**-scoped — shown only in that project — or **profile**-scoped — shown in every project of the profile. In a project the panel lists the profile-scoped entries plus that project's own, in one ordered list; the scope is editable per entry (a toggle in the inline editor), and a new entry defaults to project scope.
- **Order is manual.** The whole entry row is drag-reorderable (no grip handle), newest on top; the order persists as a REAL `position` per entry (smaller = higher), so a profile-scoped entry keeps a consistent order across projects while project entries interleave per project. A drag writes only the moved entry's fractional midpoint position.
- **Filter** the list by `tags` (chips) or `agent_type` (brand icons) present in it — narrowing only, never hiding a scope.
- **Insert flow**: an entry's **Insert** action **pastes the body into the focused terminal's stdin without submitting** — wrapped in bracketed-paste sequences (`ESC[200~ … ESC[201~`), because a raw multi-line write would let each newline submit a partial prompt to the agent — plus **Copy** to the clipboard, **Edit**, and **Delete** (which asks for confirmation inline — a warning line with Delete/Cancel, since there is no undo). Only a focused terminal/agent tab accepts stdin; otherwise the insert nudges you to focus one.
- **Reading layout**: an entry is text first — the optional title, then a readable multi-line body preview — with a single meta line BELOW the text carrying the scope label (Profile-wide/Project), agent mark, tag chips, and the entry's tools. The tools are **always visible** (never hover-revealed), so pointing at the list reflows nothing.
- **Management is inline — no modal.** `+` opens a spacious composer at the top of the list; a **click** on a row expands that row into the same editor in place (multi-line body with room to breathe, optional title, scope toggle, comma-separated tags, optional agent association; ⌘↵ saves, Esc cancels). A click on the row's own action buttons does not open the editor. Outside a project the scope toggle is absent — entries there are profile-wide by definition.
- **v1 is literal plaintext**: no templating variables, no sharing between profiles (a coworker's bank is theirs; copy-paste is the sharing mechanism). Both are possible later; neither should complicate v1.

### Layouts

Application 26.17 adds optional version-1 `window_arrangement` storage to the
existing named-layout CRUD. Each logical window slot retains its kind, project
anchor, pane tree, active session and project slices. A profile arrangement has
at most one host and one dedicated owner per project. Project arrangements may
replace only their own host slice and their anchored detached windows; an
anchored mixed-project pane stays intact. The capture projection partitions a
profile-wide host by session ownership, reusing project detachment, while a
project-based host contributes its complete selected slice. Untitled files follow
the visible project. The browser fallback joins the captured active trees with
unique pane ids, preserves duplicate editor views and retains one terminal viewer
per session. Named records contain no dirty text, native placement or credentials.
Migration 42 adds nullable arrangement JSON and leaves legacy rows unchanged.
Renaming preserves the descriptor; an explicit tree save from an older/browser
client replaces it with a single-tree layout. An arrangement PATCH must include
its fallback tree; explicit null clears the descriptor. Unknown descriptor
versions, duplicate window slots/owners and cross-project scope are rejected.
New writers must gate the field on application 26.17.

Application 26.18 adds private coordinated capture from a registered host window.
It serialises with native refresh/reload, checkpoints the live participants in
the selected host/profile or project, waits for every reply and resumes survivors
before returning. A failed checkpoint, changed membership/route, closing window
or unavailable renderer rejects the capture. Closed returned projects supply
their retained snapshot without reopening a renderer. Replies contain window
identity, snapshot and revision; draft buffers, view caches, geometry and host
transport targets stay out of this projection.

Desktop recovery state version 3 adds atomic multi-window arrangement transactions
beside the existing pane handoffs, with version-2 working-set migration on read.
Preparation locks every affected window and retains its original ownership and
working set. Staged native creation cannot add a destination to the reopen set.
Commit rechecks scope membership and all revisions, requires every prior dirty
buffer in an open destination, and publishes all workspace revisions, openings,
retirements and returned-project consumption in one write. Other profiles and
hosts retain their records. Project-mode host slices outside the selected project
are protected. Placement changes during staging remain local and survive commit.
Only the recorded host owner may commit, cancel or inspect the outcome; committed
replies are idempotent. Restart cancels uncommitted arrangements and preserves
committed ones. Older working-set readers reject version 3.

Application 26.19 adds the renderer participant under
`web/features/windows/arrangements/`, using the existing working set and shared
Workspace/dashboard. Shell-directed seal commands fence interaction, persist a
revision and unmount old models before returning a capture. A stage command must
match the durable prepared revision and acknowledge the mounted presentation,
including workspace chunks, within eight seconds. New/replaced renderers receive
a separate `stagingArrangement` context and cannot seed or write a partial working
set. Verification unmounts the prepared views again and rejects changed profiles,
routes or buffers before voting. Commit adoption checks the exact next durable
revision; cancellation restores the original route and content, retaining late
drafts visibly. A new renderer remains sealed on cancellation for the shell to
close; an existing renderer replaced during preparation must reload its retained
original. Staged windows cannot offer or accept native drags. The renderer never
commits ownership itself.

Application 26.20 connects the private host-only apply/observe bridge to native
matching, renderer planning and atomic recovery. The coordinator shares the host
navigation lock with capture, refresh and quit. It reserves exact pane slots
before assigning compatible open panes, reuses the unique dedicated project owner
(including a closed returned project), and creates missing slots with deterministic
host/profile-scoped ids. Saved keys cannot select windows outside those candidates.
Closed exact pane slots retain their working set and placement when reopened.
The management host stays open even if the saved arrangement has only detached
slots. Other hosts/profiles and project-scoped neighbours remain untouched.

The renderer replaces structure while retaining live chrome, transfers matching
drafts and view positions, and adds recovery tabs for omitted dirty files. Distinct
dirty copies remain independent when their windows survive; an ambiguous merge
rejects the plan. Project-scoped application replaces only the selected host slice
or its selected portion of a profile tree, leaving unrelated slices and the host's
mode intact. Anchored mixed-project panes remain whole. Retired/returned working
sets contribute drafts before their presentation is emptied. Restored native
working sets use their own stored layout mode through remount/reload; new seeds
still use the client preference, and an explicit preference change invokes the
existing conversion. Layout application never changes that preference globally.
The Appearance switch shows the native working set's actual mode; a deliberate
toggle applies even when the browser default already equals the requested value.

Sealed captures must match durable revisions. The native owner checks membership,
routes and renderer generations, opens missing destinations under its existing
navigation lock, waits for all mounted acknowledgements, verifies retiring sources
as well as surviving destinations, and commits ownership once. Only then may native
sources close. Failed capture/planning consumes the operation id as a durable
cancellation too. Lost replies use outcome observation; terminal renderer finish
observations are idempotent. A replaced renderer reloads its original after
cancellation. A new destination supplies its final sealed capture before dismissal;
late edits instead keep that window as an atomic, visible draft recovery record.
Failed final recovery acknowledgement leaves its renderer available, never silently
destroys it. Startup cancels unfinished preparation and retains committed/recovered
windows.

The host-only Layouts popover now uses coordinated capture/apply when the desktop
bridge supports both and the host supports arrangement storage (application 26.17).
Its save-scope selector defaults to the visible workspace scope, or profile-wide
on the dashboard, and can select a project whose workspace is detached. Native
dashboard actions use the desktop working set, never the browser sessionStorage
fallback. Saved captures fold closed returned projects into the logical host;
they do not reopen those projects as dedicated windows. Named records contain
portable structure and the single-tree fallback, never drafts or native bounds.
Saving adopts the name without reloading panes. Same-scope duplication preserves
the arrangement; cross-scope duplication copies the ordinary tree into the selected
scope. Structural comparison includes every window and stored slice, independent
of native ids, window ordering and transient focus. Scope changes or uncertain
captures require the existing inline replacement confirmation. Opening the popover,
changing host layout state and returning focus refresh its observation; saving
always captures again.

Native loading runs through the durable coordinator. Legacy single-tree rows
consolidate only their scope into one host presentation, retaining dirty work
through recovery tabs. A project load opens that project in the host unless its
saved arrangement has a dedicated project owner. The operation controller survives
React remounts; a lost reply observes the same operation id without redispatch.
An unresolved outcome blocks another load until its recorded result can be checked.
Browser loading continues to use the ordinary tree and existing scope transitions.

Saved layouts (12.2) are named snapshots of the centre tiling tree a profile can save and load. The **Layouts popover** is a top-bar popover between Settings and the Scratchpad, in the Scratchpad's mould (anchored panel, inline management, no modal). It is a LIST, not a dashboard (redesigned 2026-08-03): the live layout's own state is carried by its ROW, so nothing above the list repeats it. The current layout's **name reads green with `Active`** when it matches what is saved and **red with `Unsaved`** when the live tree has drifted. Drift is a structural comparison (`layoutSignature`): node ids, active/preview tab focus, and sub-0.1 resize noise are ignored — switching tabs is not a layout change — while tab identity, split structure, and pane proportions count. What sits above the list is only ever the name FIELD for the live layout: permanently while it has no row of its own — "Unnamed layout", the scope a save would capture (the current **project** under `projectBasedLayout` — the default — and **profile**-wide with it off), `Unsaved`, and the field that names it — and on demand from `+`. The captured payload is exactly the scoped slice — `{layout_tree, active_session}` — never shell chrome (sidebar modes and sizes stay live state). **Under project-based layout the catalogue narrows to the open project's layouts plus the profile-wide ones**; otherwise it is the whole profile's (the `?project=` filter on GET /api/layouts remains for other callers). Hiding other projects' rows is what leaves **exactly one current layout** in the list at any time — their slices carry their own `layout_ref` and are still restored on arrival, they simply are not shown or markable from a project they do not belong to. A project name under a row is what marks its scope: **profile-wide rows carry no label**, since that is the absence of one. The list stays **filterable by project** — chips in the Scratchpad's mould over what the catalogue actually holds, narrowing only, hidden when there is only one kind to show. **Every row carries four actions** — rename, save-as (save glyph), duplicate (copy glyph), delete — and everything they write takes the provenance the CLIENT SETTING implies right now, never the row's own: scope is fixed at creation, so a save-as invoked from another scope's row writes the current scope's namesake (created when absent) rather than moving a layout between scopes. **Save-as on the current layout is simply Save.** On any other row it asks first — "Overwrite “X” with the current layout?" for a row it can write in place, or "Save the current layout as “X” here?" when the row belongs to another scope — and then the live layout adopts the result as its name, exactly as Save As does elsewhere. **Duplicate means the same thing on every row**: a copy of what is SAVED there under a name asked for inline, leaving the live layout — and which layout is active — exactly as they were. Duplicating the current layout therefore copies its saved version WITHOUT the unsaved changes on top. Creating from the live layout is a different act with its own affordance: **`+` in the header** (the Scratchpad's composer gesture) opens the same name field an unnamed layout shows, saves the live layout under that name with the provenance the setting implies, and makes it the active layout. A save-as targets the row that was clicked, never one resolved by name — nothing stops two layouts sharing a name. **Loading a project-scoped layout makes its project the active one**: the load lands in that project's slice, flips `projectBasedLayout` on if it was off, and follows the URL to `/project/<id>` — without which the workspace would sit in a project whose slice is not the one just loaded and nothing visible would change. Rows load on click, and rename, naming a copy, and every confirm expand inline; the discard-confirm is computed against exactly the state a load replaces — the visible head for the open project's own layouts and profile-scoped loads under profile mode, the target project's slice for cross-project loads (its unnamed content or drift from its `layout_ref`), both for a project-scoped load under profile mode (the live profile layout shards away AND the target's preserved slice is replaced) — and a profile-scoped load under project mode confirms nothing, because it retains every slice. **The dashboard loads (and saves) too**: the layout state exists whether or not a workspace is mounted, so without one the popover drives the persisted snapshot directly (`useDashboardLayouts` — the working set over the profile row, written immediately rather than debounced; safe because no workspace `useUiState` handle is alive in that window to race with), and the next workspace open restores the result. Under the profile-wide mode the dashboard behaves as a workspace does (the profile layout is the current one, and its row says so); under project-based layout there is no single live layout at all — every project keeps its own — so the popover says that in place of any head, drops the row actions that would need one, and still loads, with the discard-confirm computed against the target project's slice. Loading prunes the stored tree against the daemon's full live-session list (untitled tabs always keep), and when it would discard unsaved changes an inline confirm warns first. The live layout keeps persisting exactly as before — closing and reopening the app never changes it; a saved layout is only a named restore point.

**Cross-scope loads flip the setting, with the conversion suppressed.** A saved layout remembers the mode it was captured in, and loading one whose scope disagrees with the client's `projectBasedLayout` setting switches the setting as part of the load — stamping `layout_mode` and writing the target state BEFORE flipping the setting, so the one-shot union/split conversion (Reload semantics below) finds the snapshot already converted and cannot overwrite the layout being loaded. Loading a **profile**-scoped layout under project mode installs its tree top-level and turns the setting off; the union that a plain toggle would run is suppressed, and the stored `project_layouts` slices are left in place rather than cleared — nothing is erased. Loading a **project**-scoped layout under profile mode splits the current profile tree into the OTHER projects exactly as the plain toggle would, while the current project takes the loaded layout instead of its shard. In every split — load-driven or plain toggle — a shard never overwrites a stored slice (`mergeShardedLayouts`: existing slices win, shards fill only the gaps), so per-project layout storage survives the round trip.

**Projects are the workspace unit.** A project belongs to one profile and one repo, and owns a set of sessions (persisted UI state belongs to the profile — see Reload semantics below). The dashboard (`/`) lists the current profile's projects only — there is no cross-profile view (decision 2026-07-13); day-to-day work happens inside `/project/:id`. On the dashboard each card can be **renamed** (name only; the path is the repo's clone location) and **archived** — a reversible hide that drops it into a collapsed "Archived" disclosure at the bottom while retaining every session, worktree, and bit of data (reopening restores it). Both actions are on hover buttons in the card's corner and on a right-click menu. Cards are **drag-reorderable**, newest-first until dragged, with the order persisted per profile in `profileSettings.projectOrder` (the same order the cross-project session sidebar inherits — §12). New sessions are always created within a project, which supplies the profile, repo, and defaults — so the new-session modal reduces to account → base branch (the branch/directory toggles seeded from `profileSettings.sessionDefaults`, both kinds defaulting to the shared base-branch directory since 2026-08-03; ticking separate-branch shows the Branch field, unticked warns — §4 Relaxed isolation) → title/prompt. **Which** project is retargetable in the modal itself (decision 2026-08-03), seeded from the gesture that opened it — the workspace's current project, or the one whose session-sidebar header was right-clicked ("New agent/terminal in this project"). It is deliberately not a peer of the pickers below it: the project name sits inside the modal's description sentence as a dim inline dropdown that brightens on hover, with no chevron-and-field chrome, and degrades to plain text when the profile has only one project — the seed is nearly always right, so it should read as a fact you can change rather than another decision to make (§12). Switching it re-seeds the branch state, since a base branch and a directory to join belong to a repository. Session branches default to `<branch_prefix><slug(title)>` (or the session's short id when untitled); on collision with any existing branch, append `-2`, `-3`, … — never fail session creation on a branch-name clash.

**Homescreen actions and the home terminal.** Two action tiles sit in the projects grid, on the same surface as the cards: **Open project** opens the new-project dialogue — its path field autocompletes over `GET /api/fs/dirs`, and a **"browse…" folder picker** walks the same endpoint graphically (up-navigation, git repositories flagged, every row descending on click), so picking a folder works identically for local and SSH hosts, where an OS file dialog could only ever see the client machine. The path input is the picker's **single source of truth**: every navigation writes the browsed directory into the field (no duplicate path line in the picker), and "choose" fills the project NAME from the chosen directory's basename and closes the picker — and **Open terminal** opens a plain shell in the daemon host's home directory — the place to clone a repository before opening it as a project. The shell renders in a bottom pane that exists on the dashboard alone, with no tab strip or heading. It is one-at-a-time: the PTY lives on the daemon's project-less `home` stream (§6), and while it is live any spawn request returns the live shell — reopening the pane (or opening it from another window, or after a reload) reattaches with scrollback replay rather than stacking a second shell. While the pane is open the tile reads **Close terminal**, which ends the shell (`kill-shell`); the pane also closes itself when the shell exits.

**Claude app chats.** On a local or SSH host with application 28.78 a third tile, "Claude app chats", opens the archive page at `/archive`, with the import dialog and the read-only viewer at `/archive/:uuid` (§11, "Conversation history in the profile folder", Browser).

**Reload semantics.** Workspace layout is a two-tier model (decision 2026-07-14, refining the earlier single-row design below). Each **window** keeps its own working set in `sessionStorage` (`puddle.ws.<profile>`) — reloading that window restores it exactly, independent of any other open window, and windows never live-sync while open. The profile's row in `profile_states` — layout follows identity alone, not browser or project (decision 2026-07-17, replacing the earlier `(project, profile)` keying: the centre editor area is ONE surface shared across the profile's projects — the cross-project sidebar opens other projects' sessions as tabs in the same tree, so a per-project snapshot made the layout appear and vanish with the URL; before that, 2026-07-13 replaced client-uuid keying so layouts survive tunnel-port and machine changes) — remains the **seed for fresh windows**: a window with no sessionStorage entry yet (a new tab, a fresh browser, a different machine or tunnel port) loads from that row instead. The snapshot JSON holds: the **tiling tree** (`layout_tree`) — the recursive Split/Leaf tree of editor + terminal tabs and per-split pane sizes (the single source of truth for what is open and where); the explorer pin, the left-navigator mode (`sidebar_mode`), the URL-bound active session, and the shell sidebar sizes. The legacy `session_tabs`/`editor_tabs`/`active_editor_tab` fields remain in the schema for migration (`layout_tree` null ⇒ rebuild from them). **Project-based layout** (11.2, the per-browser `projectBasedLayout` setting — §12, ON by default since 2026-08-04) rides the SAME snapshot. Terminals held by the OTHER projects' slices retain **stable portal ownership** while parked and detached from their PTYs: the keep-alive host takes the union of the live tree's terminals and those slices' (`parkedTerminalSessions`). Recent viewers stay warm across project switches; older eligible viewers use the local transcript retention policy in §6 (2026-11-05). This preserves immediate move continuity without retaining an xterm buffer for every previously visited tab. Profile-wide layout never had it: one tree holds every tab. The snapshot's shape: `project_layouts` maps project id → { `layout_tree`, `active_session`, `layout_ref` } and `layout_mode` stamps which keying the layouts were last maintained under (absent/`profile` ⇒ the top-level keys are live); `layout_ref` (12.2, also a top-level key for profile mode) names the saved layout the live one derives from (§11 Layouts). The web converts exactly once whenever the setting disagrees with the stamp: profile → project **splits** the shared tree into per-project slices, each keeping the tree's structure with only that project's tabs (untitled drafts follow the open project; a slice already stored is never overwritten — the shard fills only projects without one, §11 Layouts); project → profile **unions** the slices back — structures side by side in a row split, tabs deduplicated in sidebar project order with the current project first — and clears them. **Node ids are unique within a tree** and the transition must keep them so (decision 2026-08-03): every shard is re-id'd, the union deduplicates, and a tree that loads with repeated ids is repaired (and the repair persisted) before it renders. Ids are the tiling area's React keys and its resizable-panel ids, so a repeat both aliases panes (`findLeaf` reaches only the first) and trips the panel library's "Panel ids must be unique" invariant during render — which, with no error boundary, blanked every window that loaded such a snapshot in v0.0.22–v0.0.23. Everything else (shell sizes, sidebar modes, explorer pin, `session_order`) stays profile-wide in both modes, and the two-tier persistence above carries the slices unchanged. Consequences:

- A window's own reload or browser restart restores that exact window, from its own sessionStorage entry.
- A brand-new window has no sessionStorage entry, so it seeds from the profile's most recently written server row.
- Either restore path reattaches terminals via their daemon-persisted screen and scrollback snapshots (they look untouched), reopens editor tabs, and surfaces any `interrupted` or `exited` session — agent and plain terminal alike — with a plain Resume button overlaid at the bottom-right of its own pane (no verbose banner; the tab's status glyph tells the story) — restoring is not just layout numbers, it's the working session as it looked before.
- Navigating between projects does NOT switch workspaces (under the default profile-based layout): the same tree stays put, and only the URL-bound session (and with it the left sidebar's binding) changes. Under project-based layout it DOES: each project swaps in its own slice, restoring that project's stored active session. Restore-on-open prunes dead tabs against the daemon's full session list — never one project's — and only auto-navigates to the stored active session when it belongs to the project being opened.
- **A switch never unmounts the workspace** (decision 2026-08-04). The project-detail query keeps the previous project's data while the next is in flight, so the loading gate — which now needs only the project ROW, already in hand from the profile's project list — no longer replaces the whole shell for the length of a fetch. That flash tore down every open terminal (they re-attach, but the viewport was lost) and pulled the sidebar out from under a double-click mid-gesture. Anything that must be about the project in the URL waits for that project's own detail; the stale row is used only for the PROFILE, which a within-profile switch does not change.
- **Opening another project's session from the cross-project sidebar** (§12) always does two things: its project becomes the active one (the URL follows), and the session opens in **that project's** layout — as a preview on a single click, pinned on a double click or a drag, exactly as it would in its own project. Under project-based layout the two projects are different trees, so the gesture cannot open the tab where it was made: it navigates and the arriving layout opens it. A session **dragged** out of another project's group therefore lands in that project's layout rather than being filed under this one (which would have hidden it behind the very switch the drag triggers); the dropped POSITION is the one thing that cannot follow, since it names a pane in a tree that is not the destination's. Under the profile-based layout there is one shared tree, so a drop lands exactly where it was made and the URL simply follows.
- Any number of your own windows each keep an independent working set — they never live-sync — and the server row is updated debounced (~2 s), last-writer-wins, by whichever window changed layout most recently; this only affects what a _future_ fresh window seeds from, never an already-open one.
- A coworker works under their own profile and their own row. A fresh profile starts with a fresh workspace — there is no cross-profile seeding (a profile-wide layout is personal in a way a single project's wasn't), and nobody can clobber yours.
- Stale rows (not updated in 90 days) are garbage-collected by the daemon.

Transient focus (which tab is active right now) stays local to the window.

Dirty editor buffers persist independently in the browser's IndexedDB (`puddle-drafts`, debounced ~1 s) and are restored on reload; drafts are per-browser only, never synced through the daemon or between windows. A cached draft whose text already equals the file is retired as a no-op regardless of mtime: an editor, formatter, or Git operation can rewrite identical bytes, and timestamp movement alone must not manufacture an unsaved-draft warning on every project return.

**A refused save is reconciled, not just refused** (decision 2026-08-05, interaction revised 2026-08-11). The daemon rejects a write whose `expected_mtime_ms` no longer matches the file (409 `stale_file`), which in practice means the agent edited it while it was open here. Nothing is written, the buffer remains editable, and a dismissable **File changed on disk** notification offers one action: **Compare**. An unresolved conflict re-offers that notification whenever its file tab becomes the logically focused tab after having been left; dismissing it stands while the tab remains focused. Choosing Compare synchronously locks the shared buffer across source, rendered-preview, and editable-diff views, then reads the current disk version. The lock remains through loading and until Monaco has mounted the side-by-side comparison; a failed or non-text read stays locked behind an explicit Retry rather than falling back to editing. The comparison shows the **file on disk** read-only on the left against **the buffer** on the right; only after both models mount does the right side become editable, so copying a hunk across is an ordinary edit. A reconciled save expects the DISK version's mtime rather than the stale load mtime, allowing the merge to land. The two decisive answers live in the comparison (take the disk version, keep mine), and the conflict clears on reload, overwrite, or a merged save.

**⌘S also works outside Monaco.** The save action is `editor: true` — bound on the editor instance, which is right while the caret is in it and wrong the moment the focused pane's tab has no Monaco to bind (a rendered preview) or has one that has not been clicked into (a pane focused by its tab chip); ⌘S then fell through to the browser's Save Page. So each mounted editor body publishes its buffer's save in a small registry keyed by buffer identity (`save-registry.ts`), and the shell dispatcher (§11) sends `editor.save` to the FOCUSED pane's active tab whenever the caret is outside a `.monaco-editor`. A source tab and a preview tab of one file share one buffer and therefore one save, so whichever is mounted answers.

Any profile can view/attach any session (trusted shared box); the UI shows the owning profile on each project and session card.

## 12. Design system

Puddle's UI must read as a polished, intentional developer frontend — dense, calm, and visually coherent — not a scaffold of framework defaults. `HUMANS.md` at the repo root is the human-authored design brief (minimalism, rounded floating islands with empty gutters, fill-shift responsiveness, and optional continuity-preserving motion) and overrides this section wherever they conflict.

- **Shared island system** (2026-11-05): `components/ui/recipes.ts` owns field,
  compact action, menu and overlay surfaces. `--ui-*` geometry scales with the UI
  font size; touch controls retain larger targets. Menus, submenus, selects,
  tooltips and popovers share fade/scale motion and rounded, outlined surfaces;
  toasts use the same radius and shadow. Use `--nav-selection` and
  `--nav-selection-ink` for persistent gold navigation, independently of gold
  foreground glyphs. Check selected text, action/hover and danger fill pairs at
  4.5:1, including tray surfaces. Application chrome must not introduce literal
  palettes; the token guard scans source as well as theme completeness.
- **Interaction continuity**: selection identities belong to a workspace-scoped
  tray provider, not accessible labels. Remounts retain the visible marker position,
  including interrupted motion; sidebar counterparts handle orientation changes.
  Hover stays beneath selection and content. Floating tab actions are available on
  keyboard focus and touch as well as hover. Shared resize feedback outlines the
  facing island edges at 3px in the existing border colour, fading around corners;
  gutters stay empty. Internal Changes/History and archive handles also support
  arrow keys (Shift for a larger step), Home and End.
- **Reduced animation and motion**: the client setting and OS preference both
  disable decorative CSS motion. Enabling reduction cancels an active sidebar
  transition and its live-editor resize. It does not suspend functional rendering.
- **Header identity**: the hostname uses the standard primary text colour, independently of project colour.
  Explicit project colour applies to the command-palette project label and shortcut;
  profile glyph/name retain the profile's own colour.
- **Standalone native prompts**: the desktop build embeds the frontend colour tokens
  and shared prompt geometry into its connection, host-picker and SSH-authentication
  pages without external resources or a broader CSP. The last saved frontend theme
  is mirrored to `desktop-appearance.json` under the client home for subsequent
  prompts; when unavailable or set to system, prompts follow the OS. Only registered
  frontend main frames can report that bounded preference.

- **Stack**: Tailwind CSS v4 + **shadcn/ui** (Radix primitives, generated into `packages/web/src/components/ui/` and treated as owned code to restyle, not a dependency), `lucide-react` icons, `cmdk` command palette (⌘K: switch project/session, new session, open any host file/directory path, insert prompt, switch theme, open settings), `sonner` for toasts, `react-resizable-panels` for the workspace layout. No monolithic kits (MUI, Ant): they resist theming and read as generic enterprise chrome.

- **Two-layer token architecture** in `packages/web/src/styles/tokens.css`:
  1. _Primitive palette_: theme-independent colour ramps derived from the five core colours below.
  2. _Semantic tokens_: the only names components may use — `--bg-base`, `--bg-surface`, `--bg-elevated`, `--border`, `--text-primary/-secondary/-muted/-gold`, `--accent`, `--accent-hover`, `--action`, `--action-hover`, `--action-ink`, `--nav-selection`, `--nav-selection-ink`, `--danger-ink`, `--bg-tray`, `--focus-ring`, `--danger`, `--success`, `--warning`, `--status-running/-waiting/-interrupted/-idle/-terminal`, `--selection`, `--diff-added`, `--diff-removed`, plus the 16 `--ansi-*` terminal colours. A theme is one `[data-theme="<name>"]` block assigning primitives to **every** semantic token. Because the semantic tokens exist ONLY inside those blocks, the theme has to be on `<html>` before the first paint: an inline script in `index.html` sets `data-theme` (and `data-density`, and the `--ui-font-size` rem base) from `localStorage` in `<head>` — the app's own `initTheme`/`initClientSettings` still run and remain authoritative, but they are in a deferred module, and measurement (2026-08-04) showed the browser painting one unthemed frame — no ground colour at all, i.e. white — before it executed, on every load.

  The Tailwind theme maps utilities onto semantic tokens; the xterm.js theme object and the Monaco theme are **generated at runtime from the computed CSS variables**, so adding a theme is one CSS block plus one entry in a theme registry — zero TypeScript changes. A CI script asserts each theme block defines the complete semantic set and that text pairings pass WCAG AA (4.5:1 body, 3:1 large/UI elements). Terminal, editor, and chrome must visibly share one palette — a stock-dark xterm next to Monaco's default `vs-dark` inside a differently-dark app is forbidden.

  The file explorer uses coloured **Material Icon Theme** SVG artwork bundled with its MIT licence and pinned provenance under `public/file-icons/material/`. These third-party assets retain their original colours; application colours remain in tokens.css. The explorer's `--explorer-folder`, `--explorer-foreground`, `--explorer-selection` and `--explorer-hover` tokens provide theme-coloured folders, neutral text and rounded selection/hover fills in both themes. Git status colours decorate names, badges and folder icons independently of file-type colours (decision 2026-11-04).

  Monaco's ordinary-editor dirty-diff gutter follows the same semantic palette: additions use `--success`, modifications `--accent`, and deletion triangles `--danger`. These are line decorations in a reserved lane, not glyph-margin icons, and therefore remain legible and consistent in both shipped themes without introducing component-local colours.

- **Core palette** (the brand; hue is preserved within each ramp, only lightness/saturation step):

  ```css
  --altitude-blue: #7dadff; /* primary accent family */
  --krypton-green: #8be8b3; /* success / waiting family */
  --quiet-khaki: #ddb28c; /* warm neutral / attention / running family */
  --storm-navy: #001c3d; /* dark ground / light-theme ink */
  --burnt-wood: #5a2f22; /* warm ink / danger family root */
  ```

  Extended ramps: navy `#000A14 · #00132B · #001C3D · #0A2B52 · #163C6B`; blue `#A7C7FF · #7DADFF · #4A86E8 · #2E6BD6`; green `#8BE8B3 · #1FA26B`; khaki `#FBF5EC · #F7EBDA · #EAD9C0 · #DDB28C · #F0B36E · #A9743D`; wood/ember `#F2957C · #C2472E · #8C4A34 · #5A2F22`; mist (cool text ramp for dark ground) `#EAF1FB · #B9C9E0 · #7E93B3`; tertiary pastels completing the ANSI set at the core pastels' lightness: cyan `#7FD6DC` (blue×green), violet `#B9A3F2`.

- **Themes**: v1 ships `dark` (default) and `light`, plus a "system" option following `prefers-color-scheme`; switchable in settings and via ⌘K. Semantic assignments:

  | semantic token                      | dark      | light     |
  | ----------------------------------- | --------- | --------- |
  | `--bg-base`                         | `#000A14` | `#FFFFFF` |
  | `--bg-surface`                      | `#00132B` | `#F7F7F7` |
  | `--bg-elevated`                     | `#001C3D` | `#EFEFEF` |
  | `--border`                          | `#163C6B` | `#E5E5E5` |
  | `--text-primary`                    | `#EAF1FB` | `#001C3D` |
  | `--text-secondary`                  | `#B9C9E0` | `#163C6B` |
  | `--text-muted`                      | `#7E93B3` | `#6B6B6B` |
  | `--text-gold`                       | `#DDB28C` | `#8A7663` |
  | `--accent` / `--focus-ring`         | `#7DADFF` | `#2E6BD6` |
  | `--accent-hover`                    | `#A7C7FF` | `#4A86E8` |
  | `--action` (primary-button fill)    | `#EAF1FB` | `#001C3D` |
  | `--action-hover`                    | `#B9C9E0` | `#0A2B52` |
  | `--action-ink` (text on the fill)   | `#001C3D` | `#FFFFFF` |
  | `--success`                         | `#8BE8B3` | `#157A50` |
  | `--warning`                         | `#F0B36E` | `#A9743D` |
  | `--status-running`                  | `#F0B36E` | `#A9743D` |
  | `--status-waiting`                  | `#8BE8B3` | `#157A50` |
  | `--status-interrupted` / `--danger` | `#F2957C` | `#C2472E` |
  | `--status-idle`                     | `#7E93B3` | `#6B6B6B` |
  | `--status-terminal`                 | `#7DADFF` | `#2E6BD6` |

  Primary actions (buttons, checked toggles) are **ink, not accent**: mist on the dark theme, storm navy on the light — the accent blue is reserved for links, focus, and selection. The dark theme is storm-navy ground with the pastel family as light; the light theme is a white ground (HUMANS.md: white, not beige) with navy ink for primary and secondary text and a neutral grey for muted (the earlier golden bark read as distracting on hints/metadata), keeping the deep accent steps. The warm gold survives as a deliberate accent — `--text-gold` (gold in both themes) for the sidebar's glyph icons and its ALL-CAPS section headings, plus the status-running colour — while prose, paths, and metadata stay grey. Session status inverts the naive mapping (decision 2026-07-29): a **running** agent shows **amber** (work in motion, eyes-off) and **waiting_input** shows **green** (ready for you); git badges and caution copy use `--success`/`--warning`, which keep the conventional hues. Light `--success`/`--status-waiting` use a derived deeper krypton step (`#157A50`) because `#1FA26B` misses the 3:1 AA floor on the elevated ground.

- **Switches**: keep the visible track at 2.25 × 1.25 rem inside the button; mobile touch targets may grow without stretching the track or thumb. Labels remain tappable and native switch keyboard/disabled semantics are retained.

- **Cursor packages**: Appearance offers `System` (the default browser/OS pointer, interactive hand, and text caret), `Rangefinder` (a 27 px tessellated microprism spot, shrinking to 11.7 px over interactive targets), `Drafting` (a four-tick 24 px precision crosshair, contracting to an accent-coloured 14 px crosshair over interactive targets), and `Invert` (a 14 px contrast-inverting ring, becoming an 8 px dot over interactive targets). Every custom package collapses into a type-sized caret over selectable text, and the whole Monaco surface — lines, gutters and blank trailing space — is always a caret for every package. The choice is a per-browser client setting and travels with the Appearance sync group. Custom renderers replace cursors only for fine pointers; touch and embedded documents keep their native behaviour. Their renderer is portalled at document level so full-screen dialog overlays, including the command palette's side gutters, retain the selected package rather than exposing a native pointer. Pointer bursts apply their latest position in one on-demand animation frame. Role and caret-size checks are reused for the same target, invalidating on relevant ancestor/text/style changes, font completion, focus, scroll and resize. No frame loop runs while idle, and hiding or changing packages cancels queued work. Visual effects and reduced-motion rules remain shared with the existing appearance system.

- **Terminal colour queries**: the PTY owner (`puddler` for independent runtimes, the daemon for its remaining terminals) answers the OSC 10 (foreground) and OSC 11 (background) dynamic-colour queries (14.0 answered them in the web terminal — but an auto-theming agent samples the background AT SPAWN, usually before any viewer has attached, so the viewer-side answer arrived for nobody and e.g. Claude Code's `theme: auto` fell back to dark whatever the app theme; fixed 2026-08-06). Clients report their resolved `--text-primary` / `--bg-base` over the WS (`theme`, protocol 14.1 — after auth on every connect and again on theme switches; last report wins, matching the stdin rule), and the PTY layer scans output for the query sequences (chunk-boundary-safe, `pty/terminal-theme.ts`) and replies `rgb:RRRR/GGGG/BBBB`. Against a ≥14.1 daemon the web terminal consumes OSC 10/11 queries without replying, suppressing xterm 6’s built-in responder so the agent receives exactly one answer even with multiple viewers; against an older daemon it keeps viewer-side answering. Both paths suppress historical queries during replay and leave colour-setting sequences to xterm. A theme switch still takes effect on the next agent start/resume — a running agent that already sampled the background does not re-query.

- **ANSI mapping rule**: dark theme maps the pastel depth of each hue (red→`#F2957C`, green→`#8BE8B3`, yellow→`#F0B36E`, blue→`#7DADFF`, magenta→`#B9A3F2`, cyan→`#7FD6DC`, fg→`#EAF1FB`) over `--bg-base`; the light theme maps each hue's deep step (`#C2472E`, `#1FA26B`, `#A9743D`, `#2E6BD6`, …) so agent output stays legible on the white ground. Brights are one lightness step up. UI accents and terminal output are thereby the same family by construction. Every xterm viewer also sets `minimumContrastRatio: 4.5`, letting xterm correct a foreground that an agent places over an incompatible background while retaining deliberate dim text. This covers TUIs that cache their startup OSC 10/11 result and keep a dark input background after Puddle switches to light (or the reverse) without rewriting their terminal stream.

- **Type**: one UI face and one mono face, chosen deliberately and **self-hosted** (hosts and clients may be offline; no font CDNs). Mono is the workhorse of identity: session titles, branches, the powering account's label, paths, ports, and statuses are all set in mono. Set a real type scale.

  Monaco refreshes its cached font measurements after the initial document fonts settle and after subsequent font loads. Editors and diff views remain usable with fallback fonts during loading; bracket highlights, selections and carets realign when the self-hosted face replaces them.

- **Status is carried by colour, not motion.** A session's state reads from the colour of its indicator alone: `--status-running` amber, `--status-waiting` green, `--status-interrupted` ember, `--status-idle` grey, and `--status-terminal` blue for a shell so a terminal reads apart from an agent at a glance; `waiting_input` also follows the configured notification policy, and a `stale_running` session is faded to 45%. **Where a row has room for the agent's brand mark — the expanded sidebar rows and the tiling tab chips — the mark IS the indicator** (`status-glyph`), rather than a dot beside a mark saying the same thing twice; a terminal shows a terminal glyph. The mark is now the **only** indicator — the collapsed session rail was the last place a bare dot survived and it shows the glyph too (2026-08-03), so `status-dot` no longer exists.

  **There are no status animations** (decision 2026-08-03). The interface previously rippled a running dot and pulsed a waiting one — its one animated flourish — bounded to ~30 s and ~1 min so the compositor eventually settled. Both are gone: the colour already carried the state, the motion only repeated it, and every status change across every visible session was paying for frames to say so. A ring drawn around a brand mark also reads as a border badge rather than a ripple, which HUMANS.md rules out. Consequently there is nothing for `prefers-reduced-motion` to degrade and **no reduced-motion client setting** — it existed solely to switch these off. Everything in the interface is now instant or a ≤150 ms fade.

- **Density**: compact paddings, information-dense lists, tabular numerals for ports/counts; generosity is reserved for primary actions and empty states. The **Density setting** (client scope, default compact) is real since 2026-08-03: the root carries `data-density`, and `compact:` utilities (app.css @custom-variant) tighten the sidebars' vertical rhythm — session rows and rail dots close up, file-tree rows drop to h-5 — while comfortable keeps the roomier baseline.
- **A render throw never empties the window** (decision 2026-08-03). React unmounts any tree it cannot render, so before this an exception in render — or in a commit-phase effect — left a white page with no message and no way back; that, not the bugs themselves, is what made v0.0.22's hook-count change and v0.0.23's duplicate pane ids look catastrophic. `components/error-boundary.tsx` is mounted twice: around the ROUTED view (keyed by pathname, so a crash in a workspace leaves the top bar alive and navigating away clears it without a reload) and at the ROOT (the shell, providers, token gate). It states what stopped rendering, shows the error message verbatim, says plainly that sessions and worktrees are on the daemon and the layout is saved — a blank window taught users otherwise — and offers Try again / Reload. It logs the error and component stack to the console: a boundary makes a failure legible, it must never make one quiet.
- **Disclosure arrows**: `components/ui/disclosure.tsx` retains native details/summary keyboard and expanded-state semantics, hides browser triangle markers, and uses the same right/down Lucide chevron as other Puddle controls. Settings, compiler-output notices, remote account controls and mobile session actions share this primitive.
- **Shut down dialog and stopped strip** (2026-12-08): the dialog uses the shared Dialog, Disclosure and button variants with the standard overlay motion. Its node enters the page within 100 ms of the entry's event and its appear animation ends within 115 ms after that, before the review has arrived. The also-stops block reserves three lines and the afterwards block the space of the longest line its host can show (the Windows sign-in line on a Windows home), so the dialog keeps its height when the review lands. Shut down is the only danger button and the only confirmation. Steps use a check and a spinning loader icon, never a status animation on a session. While the dialog is open over a stopped host the strip waits, so only one says "stopped". The strip is a quiet elevated row with one "Start Puddle" button, never the lost-connection wording. A Start that fails says to run `puddle refresh` in a terminal, except after a Windows supervisor that did not exit, where it says to wait and open Puddle again, or sign out of Windows and back in first.
- **Honest form fields** (decision 2026-08-03): an optional field whose empty value would be silently substituted is **prefilled with that effective default** (profile branch prefix, project abbreviation, session base branch, tab-title template) — the field always shows what will actually be stored. Where empty genuinely means something (no prefix, the repository default, the clone’s current branch, the hostname), the placeholder or description says exactly that, never a value that would not apply. Numeric settings commit on blur/Enter (`NumberField`), never per keystroke — a half-typed value must not apply mid-edit — reverting on empty/invalid input and clamping to their range.

- **Narrow viewports (phones)**: the local frontend preserves its desktop layout tree and uses overlays for its navigator/session list. Phone selection never flattens or saves the desktop tree; crossing the breakpoint retains the xterm DOM and tab-local drafts. Hidden terminals send no resizes. Controls revealed on hover (tab closes, row menus, card actions) are always visible on coarse-pointer devices (`pointer-coarse:` variants).

- **Public setup guide**: deployed remote-app builds serve `/guide` (and `/guide/`) without authentication or relay access; old `/faq` paths redirect to `/guide`, preserving query strings and fragments. `packages/web/src/features/guide/guide.md` owns the editable prose, commands and table of contents; `{{APP_ORIGIN}}` is replaced with the current application origin for installer URLs. Markdown headings receive lowercase, punctuation-free ids with spaces replaced by hyphens and numeric suffixes for duplicates. GitHub-style `NOTE`/`TIP`/`IMPORTANT`/`WARNING`/`CAUTION` alerts use the shared preview styling, including within lists. Raw HTML is disabled and custom alert titles are escaped. The page uses shared typography/colour tokens, a readable mobile layout and a return link to the app. The line “For setup or upgrade instructions, see Guide.” links to `/guide` below sign-in buttons and above the signed-in host/project list, including its empty state. Content covers CLI installation channels, component dependencies and lifecycle, local/SSH daemon management, desktop platform differences, upgrade/version selection and removal/data retention.

- **Remote mobile workspace**: a minimalist distillation of the frontend, sharing its project-card content/surface, session glyphs, new-agent/new-terminal dialogue and UI primitives. The homescreen shows the Puddle mark and **Puddle Remote**, followed directly by project cards grouped by host, separated by quiet dividers. Each host uses the shared disclosure chevron to collapse its projects; catalogue connections read each approved host directly without installing the workspace transport or attaching PTYs. Unpaired/offline hosts have an explicit empty state. Settings contains appearance, the shared Ripple default switch, account security, host disconnection/reconnection and pairing management. Disconnect closes this browser's viewer and suppresses catalogue reconnection for the current visit; agents continue on the host. Pairing and desktop registration use the shared dialogues; host identity is an optional disclosure before pairing, while the exact pending browser identity stays visible for approval. Mobile and desktop browser lists share compact account-style cards with a name, status and revoke icon. Approved browser identity/expiry details expand on demand; pending identities remain visible for comparison before approval. Desktop wraps the cards in an initially collapsed Connected browsers disclosure. Both lists omit revoked records; the host retains their audit history.

  The workspace shows a muted **host/project** breadcrumb that returns directly to the home cards, with no left session sidebar. Its toolbar shows the current terminal title with an embedded session-details button, followed by **Files**. Tapping the title opens the shared Puddle dropdown with session glyphs, the current selection, all non-archived agent/terminal sessions in the active project, New agent/New terminal actions, archived sessions and project switching. The dropdown remains available in projects with no sessions. In Files, the same row holds parent/back navigation, the path, changes, refresh and a computer icon returning to terminals. Home cards and dropdown projects follow each profile's saved desktop project order; sessions follow its saved session order, using the same newest-first fallback for unsorted entries.

  Only the active project's non-archived sessions appear in the dropdown; other projects remain available below them. Select a session to open its terminal, then use the session-details button for information, rename, resume/stop or archiving. The dropdown's archive action opens the existing archive browser. Extra shell creation is absent from session details; New terminal creates a standalone terminal through the shared new-session dialogue. Terminal ownership survives view/project/session switches, with older offscreen viewers following §6’s local transcript retention policy; visible disconnected terminals remain mounted. Terminal selection and drafts are scoped to service/account/host.

  Files follows the active worktree, falling back to the project's repository when there is no session. Tapping its path or filename opens a dialogue prefilled with that exact directory/file path. The existing resolver, addressed through its directory target and validated `root`, accepts files and directories, absolute or `~/` paths, and paths relative to the current browse root. Resolution errors leave the current view intact. A resolved file opens the inert viewer and binds its containing directory for Back; a directory opens the tree. Single taps select files; double taps/clicks (or Enter / the selected row's view button) open the viewer, whose back button returns to the same directory. Holding a file row opens the shared context menu with Download; scrolling cancels the hold, and release does not open the file. Remote downloads preserve the filename and bytes through the existing bounded `preview-asset` route (8 MiB per file); directories and unresolved links have no download action. A visible pending notice covers the read, and leaving the row/host or changing connection generation cancels the browser save. Local mobile downloads use the existing authenticated download route. File content uses native DOM text selection, extends held drags across the visible text, and shares the explicit Copy action with terminals; ordinary swipes retain native scrolling. Change review remains available inside Files, with no nested Changes/Files/Refresh toolbar or second file browser. Each diff hunk stacks Before above After, with real line numbers, addition/deletion counts, theme-derived line fills and stronger changed-word highlights. Diff calculation and word highlighting are time-bounded; reviews above 5,000 diff lines fall back to the full Before/After text views. Added, deleted, renamed, binary and missing-final-newline files retain explicit handling. Source and change review remain escaped, selectable text. A file-view **eye toggle** switches Markdown (`md`/`markdown`/`mdown`), HTML (`html`/`htm`) and the desktop image/audio/video/PDF formats into their shared renderers; each newly opened file starts in source, while a tapped Markdown file link opens its target in preview when supported. Preview state stays local, with no editor buffers, locking, following or scroll synchronisation. Refresh reloads source and assets. Markdown keeps sanitisation, maths and Mermaid; HTML supports inline and local JavaScript and styles. Remote assets use `GET /preview-asset` (21.1): each file is capped at 8 MiB before base64, streamed with a second size check, and returned as bounded JSON under the existing host lease and encrypted response limit. Two concurrent asset reads leave request capacity for the workspace; queued reads cannot cross hosts. Relative/root-relative references use the same validated browse root as the source. As on desktop, nested CSS URLs and JavaScript imports are not recursively resolved. Raw media/download endpoints, directory archives, editing and Git mutations remain unavailable remotely.

  HTML runs in an `allow-scripts` iframe **without `allow-same-origin`**, loaded from the static `/preview.html` shell. Its response CSP enforces the sandbox even on direct navigation and permits document scripts/styles and data assets; only its parent can provide a document through its one-use message listener. No credentials or request capability enter the frame. The main app retains `script-src 'self'`; its CSP permits the shell and media blobs without allowing inline application scripts. The remote app deployment, daemon (21.1) and host connector must be updated for previews; the toggle is hidden on older daemons. Remote protocol remains 3.

  Tap the terminal to type directly into xterm; taps reach xterm unchanged, so applications with mouse reporting receive them (for example to place their own caret). On iOS, xterm's hidden textarea holds five rows of blank padding with the caret in the middle, never typed text. The spacebar trackpad requires a displacement of two native caret steps in a direction before sending one arrow key (honouring application cursor mode and one-shot modifiers) and recentring. Smaller movements stay within the padding, so reversing cancels them naturally; row changes take priority over columns, and larger jumps still send at most one arrow. Typing, key release, focus changes and composition reset partial movement, and inactive terminals recentre without sending input. Keys keep xterm's handling; handled key events cancel native insertion, including keypress-only spaces and capital letters, so the beforeinput fallback cannot send them twice. Keyless insertions (predictions, dictation, keyless deletion/return) and IME commits are forwarded directly so they cannot edit the padding, and are dropped while the terminal is inactive. Autocorrection stays off. Other platforms keep xterm's input unchanged. A per-terminal bottom strip provides an image picker, Escape, Tab, arrows, Enter, Ctrl-C and one-shot Control/Option/Shift modifiers labelled with the Mac symbols ⌃/⌥/⇧, retaining full accessible names and pressed-state highlighting. Strip keys use a compact 2.25rem minimum width and 0.375rem horizontal padding, retaining their 2.75rem minimum height. Tap a strip modifier, then the target key; the software keyboard’s Shift state does not modify a separate strip button. Shift+Left sends `CSI 1;2D`, Shift+Tab sends back-tab, and Shift+Enter uses CSI-u. Modifiers combine, apply to normal and application-cursor arrows (including the iOS trackpad), and clear after a key; device replies and mouse reports leave them pending. Unmodified strip arrows honour the terminal’s current application-cursor mode; touch key controls activate once on touch release and use hardware-equivalent sequences; any tap on the strip — a key, a gap between keys, a disabled or slightly moved key — suppresses Safari's synthetic click and focuses the terminal, so it keeps (or raises) the keyboard. The image picker and composer toggle keep their own click. Horizontal drags scroll the strip without sending a key. The image picker replaces the keyboard button and shares desktop clipboard image paste (§7): upload to the placement's `.puddle/pastes/`, then insert its relative path, never submitting, into whichever input was used last: the optional composer's draft (at its caret) when it is open and was focused after the terminal, otherwise the terminal. Remote insertion is acknowledged and never replayed. Remote uploads use the capability-detected connector-local `POST /api/worktrees/:sid/paste-upload` (§6), preserving original image bytes up to 4 MiB. Originals up to 20 MiB are accepted; larger PNG/JPEG/WebP images are recompressed/resized in the browser to fit 4 MiB with a visible notice, while larger GIFs are rejected to preserve animation. The picker shows acknowledged upload progress and an explicit cancel action, and cancels when its terminal changes or disconnects. Cancellation prevents path insertion; a final save already dispatched may leave a completed file. Uploads and insertion never continue across connection generations. Older connectors keep legacy pastes up to approximately 191 KiB and show an upgrade message for larger images. Update the host connector and static app for the larger limit; ordinary requests retain the 256 KiB cap. An optional multiline composer retains unsent drafts and uses xterm's bracketed-paste encoder with acknowledged delivery. VisualViewport height/offset and safe-area sizing keep the strip above the keyboard and shared dialogues within the visible area. Real iOS/Android keyboard behaviour remains a physical-device acceptance check.

  The remote document stays fixed to the visible viewport; the dashboard, files, session dropdown and dialogues own their native scrolling without chaining to the page. The shared terminal translates quick single-finger drags into normal-buffer scrollback or xterm-encoded wheel/alternate-screen input when the application owns scrolling. A held finger selects a word locally; dragging then extends the selection across rows, with edge scrolling through normal-buffer history. A shared Copy action writes the selected text only after a tap; selecting never sends agent mouse input, copies automatically or opens the keyboard. The same terminal menu offers Paste, including when holding an empty cell. Paste reads clipboard text only on an explicit tap, focuses the terminal, and uses xterm’s existing newline/bracketed-paste encoder without adding Enter or applying touch modifiers. Remote delivery is acknowledged without retries; a host, connection generation or active terminal change while clipboard permission is pending cancels insertion. Clipboard denial leaves the menu available with a visible message. File selection retains Copy only. Swipe distance follows terminal row height, swipes never focus the keyboard or become clicks, and pinch zoom remains available. Touch scrolling supersedes pending resize-position restoration just like a mouse wheel.

- **Quality floor**: visible keyboard focus everywhere (`--focus-ring`); session tabs, palette, and explorer fully keyboard-navigable; empty states direct action ("No sessions yet — press ⌘K to start one"); error copy states cause and fix, never apologises vaguely.

- **Window title**: a project workspace shows only its project name. A detached pane shows its active file basename or session label. Do not add the app name, host label or waiting count. Dashboard titles retain their host/status identity; session indicators and notifications carry attention within workspaces.

### Single-tab pane presentation

A pane with one tab uses its full content area without a title strip. Its thin top
edge retains drag, context-menu and keyboard access and shows the full file path
on hover: relative to the displayed file tree when contained within it, otherwise
absolute. File/session information stays inside the pane below the floating action
tray in the stacking order and cannot intercept its clicks. The tray sits close to
the right edge, with a continuous hover bridge from the top-right corner.
Floating actions retain their own portalled tooltips. Opening or dropping
a second file preserves the first and restores the normal tab strip; subsequent
preview replacement in a multi-tab pane retains the usual preview slot behaviour.
Closing back to one tab restores the full-pane presentation. Session hover fills
slide between rows in either sidebar state, beneath content and selection, and
become immediate when reduced motion is enabled.

## 13. Repository conventions

- Monorepo (pnpm workspaces): `packages/daemon`, `packages/web`, `packages/cli`, `packages/shared` (zod schemas + WS message types shared by all three).
- Within packages, group source files by responsibility and keep feature-specific components, state and helpers together. Large features use subdirectories (for example editor buffers, notebooks and previews); their root holds composition modules. Web, daemon and CLI tests mirror feature responsibilities under `test/`, with shared fixtures in `test/helpers/`. Keep public package entry points stable and use direct internal imports. The detailed directory map lives in `CLAUDE.md`.
- TypeScript strict everywhere; vitest for tests; eslint + prettier; MIT licence.
- `CLAUDE.md` at the repo root governs agent conduct and links `CHANGELOG.md`; see those files. Archived changelogs live in `docs/changelogs/CHANGELOG-vX.Y.Z.md`.
- **Licensing rule**: this is a public MIT repo. Do not copy code from AGPL projects (e.g. claude-squad) — studying their approach to worktree/PTY edge cases is fine; verbatim or near-verbatim code is not.
- No company-, team-, or person-specific strings anywhere.

## 14. Phases and acceptance tests

Each phase must be independently verifiable before the next starts.

- **Phase 0 — scaffold.** Monorepo, CI (typecheck + test + build), CLAUDE.md/CHANGELOG.md conventions in place. AT: `pnpm build` produces daemon with embedded UI assets; CI green.
- **Phase 1 — daemon core.** Profiles/accounts/repos/projects/sessions CRUD; local-security layer (token, Host/Origin checks — §2); permissions-gate enforcement; claude-code adapter; worktree create/remove (per-repo mutex, fetch policy, onboarding preamble injection from onboarding_notes + marker-file notes sync); PTY spawn with `CLAUDE_CONFIG_DIR`; WS streaming; append-only logs; reconcile pass. AT: via curl + wscat only — two sessions on two accounts stream interleaved output; requests without the token are rejected; `skip_permissions: true` against a closed gate returns 400; `systemctl --user restart puddled` marks sessions interrupted; resume restores both conversations; logs replay; a session on a fresh worktree receives the onboarding preamble (and a hand-off session in the same worktree does not); writing `.puddle/onboarding-notes.md` updates `repos.onboarding_notes`.
- **Phase 2 — UI shell.** Design system foundation first (tokens.css with both themes + registry, CI token/contrast check, Tailwind + shadcn setup, fonts, runtime-generated xterm/Monaco themes — §12), then: project dashboard; project workspace with session tabs and live status indicators; terminal attach with replay; new-session modal (account → base branch → optional branch name; title and first prompt are given later, in the session itself); interrupted-session resume button; theme switcher; **settings panel** (all §11 sections; permissions gate with its confirm dialogue); ui_state persistence and restore-on-open (AT: open a project with three sessions and two editor tabs, kill the browser, reopen `/project/:id` — identical workspace; AT: switching theme restyles chrome, terminal, and editor together with no reload).
- **Phase 3 — files, diff, history.** Tree browser, Monaco editing, diff tab (editable modified side), history tab; file transfer (drag-in upload onto explorer folders, context-menu download with zipped folders — §8). AT: edit a file in the diff view; the agent's next `cat` of it shows the change; commit list matches `git log`; drag a file from the local desktop onto an explorer folder — it appears in the worktree; download a folder — a zip of its contents arrives.
- **Phase 4 — terminal links.** URL and file-path link providers share wrap-aware cell mapping; file paths use resolve validation and open-in-editor deep links. File-path ranges span every visual row after soft wrapping, terminal-rendered hard wrapping at the right edge, and resize reflow; resolve validation keeps inferred hard-wrap joins from lighting up unrelated text. AT: cmd+click on `src/x.ts:42` in agent output opens Monaco at line 42.
- **Phase 5 — ports.** Detection table + copyable `ssh -L`; then tier-2 proxy with WS upgrade. AT: a Vite dev server started by an agent is usable through `/proxy/...` including HMR.
- **Phase 6 — CLI.** `puddle launch` bootstrap/upgrade/tunnel/browser; `attach`, `status`, `logs`; **the serving switch**: the CLI serves the UI at a stable local origin and proxies `/api` + `/ws` (local and SSH modes alike — §2), the daemon build stops embedding web assets and its default binding moves to `127.0.0.1:7434`, and the shared protocol handshake with confirmed older-major daemon updates goes live (§6). AT: on a box with no puddle installed, one `puddle launch user@host` lands in a working frontend at `http://localhost:7433`; `puddle launch` locally lands in the same frontend at the same origin; against a daemon with an older protocol major, `launch` shows the interrupted-session count, asks for approval, updates it and reconnects; cancellation leaves the host untouched.
- **Phase 7 — more agents + continuation. DONE.** codex, opencode and gemini-cli adapters (gemini-cli beyond the original scope), capability matrix verified against installed versions, degradation paths exercised; cross-agent (tier-2) hand-off (AT: hand off a claude session to codex — new session in the same worktree opens with the transcript summary as its first prompt). **Tier-1 same-agent migration ships ahead of this phase** (Workstream S, on the shared conversation store): `POST /api/sessions/:id/migrate` and the session menu's account item (first "Move to account…", now "Continue on…") are already live for claude-code; its acceptance script is `docs/acceptance/tier1-migration.md` (AT: exhaust-simulate a claude session, migrate it to a second claude account — conversation resumes with history intact). Phase 7 extends migration to the newly added agents and adds the tier-2 hand-off.
- **Phase 8 — polish.** **Scratchpad** (right-sidebar CRUD, drag-reorder, tag/agent filter, insert-into-terminal + copy; AT: save a profile-scoped prompt and a project-A-scoped note — from project B the profile prompt shows and the project-A note does not; insert pastes into the focused terminal without submitting); waiting_input notifications (desktop delivery + optional sound), archive/cleanup flows, log rotation (size cap from config.json), shell tabs.

## 15. Open questions (resolve during build, record decisions in CLAUDE.md)

1. ~~Exact resume/session flags for the installed codex and opencode versions.~~ **Resolved (Phase 7).** Verified against codex-cli 0.146.0, opencode 1.18.10 and @google/gemini-cli 0.53.1; every finding is pinned in the adapter header with the version checked, and the per-adapter notes in §5 are rewritten from those runs. A logged-in Codex 0.146.0 run on 2026-08-03 also resolved its status regex: the idle composer is `› … <model> · <directory>`, not `? for shortcuts`. The remaining live-only questions — OpenCode and Gemini CLI status regexes, whether Codex honours its bypass flag on resume (openai/codex#9144), and the live behaviour of Gemini CLI 0.73.0, whose `--resume` takes a full UUID for a chat with resumable content (read in its bundle, K22, no signed-in run yet) — are tracked in `docs/acceptance/phase-7-agents.md`.
2. ~~Session-file portability between accounts (tier-1 migration).~~ **Resolved (Workstream S).** For claude-code no file moves at all: the conversation lives in the profile's shared store and every account reads it through a symlink, so migration is "resume under the other account's config". Verified against Claude Code **2.1.209** that `--resume` reads a conversation through a symlinked `projects/<dir>` and tolerates missing `todos/` (per-account, does not travel). The `migrateSession` copy-and-rollback hook remains the specified fallback for agents that can't share state; the full two-account end-to-end flow (adopt under A, resume under B with B's real credentials) is the acceptance script `docs/acceptance/tier1-migration.md`.
3. Whether `claude --session-id` is accepted by the currently installed Claude Code version; if not, fall back to post-launch discovery of the newest JSONL in `<config_dir>/projects/<cwd>/`.
4. ~~systemd user-session availability on the target box (`loginctl enable-linger`); confirm the fallback supervisor path works.~~ **Resolved (2026-08-13).** The installer prefers a working systemd user manager and otherwise records launchd/nohup/none. An SSH launch whose recorded nohup child is dead holds `puddled` in a frontend-owned exec channel and stops that daemon on close. Independent host-session owners may survive or be reaped by host policy; reconnection adopts survivors and reconciles ended owners using the host auto-resume setting. A live or supervised daemon is never joined by the fallback.
5. ~~Proxy base-path limitation: decide whether to attempt HTML rewriting (probably not for v1) or document the `ssh -L` fallback per port.~~ **Resolved (2026-07-14): no HTML rewriting — referer recovery instead.** The frontend origin 307-redirects any non-`/proxy` request whose `Referer` is a proxied page back under that page's `/proxy/<sid>/<port>` prefix (see §9 tier-2 caveat (c)), which fixes absolute asset paths and absolute `fetch()` calls without touching response bodies. Residue: WS handshakes and `no-referrer` policies carry no Referer — the per-port `ssh -L` copy remains the escape hatch.
6. Multi-host UI (post-Phase 6): whether one CLI process can serve several host connections from a single origin (path-per-host routing, e.g. `/h/<host>/…`) instead of one origin per SSH launch. The CLI-serves-UI architecture (§2) leaves this open; one-origin-per-connect is the v1 answer.
