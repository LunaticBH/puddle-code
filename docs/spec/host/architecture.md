# Host and client architecture

[Back to SPEC](../../../SPEC.md)

**The CLI serves the UI; the daemon is a headless API server.** In both local mode (`puddle launch`) and SSH mode (`puddle launch user@host`) the browser talks to one stable local origin — `http://localhost:7433`, served by the `puddle` CLI — and the CLI reverse-proxies `/api` and `/ws` to the daemon: directly to `127.0.0.1:7434` locally, through the SSH tunnel remotely. One serving path for both modes, no CORS (single origin), and no host- or tunnel-port detail ever reaches the browser. The daemon is host-agnostic: it binds `127.0.0.1:7434` and neither knows nor cares where the client is. UI updates ship with the CLI — updating the CLI once updates the frontend for every host it connects to; the daemon is only forced to update when the protocol breaks (§6 Protocol versioning).

- **`puddled`** (daemon): Node 22 LTS — pinned, and shipped inside the release tarball, so the choice never depends on the host. Hono for HTTP, `node-pty` for terminals, `better-sqlite3` for state; both are native modules and ship prebuilt in the tarball. API only — no web assets. Binds `127.0.0.1:7434` by default (installs that predate the serving switch are migrated off the old 7433 default once, via a file-only `configVersion` marker in `config.json`). If that preferred port is already in use the daemon **falls back to an OS-assigned free port instead of crashing**, and records wherever it actually bound in `~/.puddle/runtime.json` so clients can still find it (§10); every start prefers `config.json`'s port, so the daemon returns to it as soon as the conflict clears. (Bun is fine as dev tooling; the daemon itself runs on the pinned Node.)
- **Web UI**: React + TypeScript, xterm.js (+ fit, web-links addons), Monaco (`@monaco-editor/react`). Built to static assets shipped inside both the standalone CLI archive and npm package (`@puddle-code/cli`).
- **UI-only development preview:** `pnpm --filter @puddle/web dev:preview` serves the real React frontend at localhost:5174 with an isolated sample profile/project and browser-memory files. The live development frontend and sample preview use separate Vite dependency caches so either can restart while the other serves lazy modules. Vite mode `ui-preview` omits the authenticated host gateway entirely. Its development-only entry installs fixture requests and an inert socket; unimplemented operations return an explicit preview-unavailable response. It never starts a daemon, reads host files or relaxes production authentication/protocol checks. Sample file saves last until reload; normal appearance settings remain available. Production builds exclude the preview entry and fixtures.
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
├── profiles/<profile_id>/accounts/<agent_type>/<label>/   # per-account agent config dirs (created by puddle; id-keyed — names are display labels)
├── profiles/<profile_id>/sessions/<agent_type>/<store-key>/   # shared conversation store: canonical adopted conversation dirs, symlinked into each account (§5)
├── remote/profiles/<profile_id>/       # independent remote registration, identity, grants and retirement retries
├── worktrees/<repo_id>/<session-id>/   # repo_id, not repo name — names can collide
│                      /branch-<slug>/  # shared worktrees for separate_branch = false sessions (§4)
├── logs/<session-id>/<term>.log        # append-only PTY output, one file per terminal (agent.log, shell-1.log, …)
├── logs/<session-id>/<term>.terminal.json # atomic headless-xterm screen + scrollback snapshot for attach (§6)
├── cockpits/<target>.json               # CLIENT side: frontend registry; legacy on-disk namespace (§10 puddle list/kill)
└── logs/frontend-<target>.log           # CLIENT side: a background frontend's own output
```

Puddle NEVER mutates or adopts agent config directories it did not create (e.g. an existing `~/.claude` or `~/.codex`). Every puddle-managed account gets a fresh directory under its profile's subtree, populated either by puddle's login flow or by **import**: `POST /api/accounts {import_dir}` COPIES a pre-existing config dir into the new puddle-owned dir, byte-for-byte and read-only — the source is never touched again, nothing is parsed beyond the agent's own state file, and the account's logged-in flag is set by asking the agent (adapter `checkLoggedIn`), never assumed (macOS keychains bind OAuth tokens to the source path, so credentials may not travel with a copy). This keeps puddle state disjoint from whatever else runs on the box.

**Puddle never reads agent-account credentials — no exceptions.** Subscription rate-limit usage (the profile panel's progress bars) is fetched by asking the agent's own CLI (for claude-code: `claude -p /usage`, print mode, run with the account's config dir), so the agent authenticates itself exactly as an interactive session would and puddle touches no tokens. Results are cached per account in the daemon (each fetch spawns a process) and every failure — logged-out account, missing binary, timeout, unrecognised output — yields no data rather than wrong numbers. The desktop's client-side SSH askpass bridge (§10) is distinct: it transiently relays a response from its authentication dialogue to the local system `ssh` process, but never logs, stores, or sends that response to puddled.

**Accounts are strictly per-profile.** The API never lists, attaches, or spawns with another profile's accounts; the UI's account picker shows only the active profile's. If a collaborator wants to use "your" underlying agent subscription, they log in again under their own profile, producing an independent config dir. Note this is organisational isolation, not security — everything runs as one OS user, so anyone with shell access can read any directory; the goal is preventing accidental credential sharing and history mixing, not defending against a malicious housemate.
