# Storage, local security and process isolation

[Back to SPEC](../../../SPEC.md)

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
persistent warning toast until recovery, with the affected paths and available
space/inodes under "Storage details". Closing it hides it until the issue changes. The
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

Self-hosted mobile access uses an outbound connector and a separately served trusted browser application, with Better Auth service login and independently approved host device identities. Noise XX carries application messages through an opaque relay; host authority continues to use protocol 18.0 leases. Remote protocol 5 is independent. There is no default hosted service or provider tunnel. See [deployment](../../guides/mobile-access.md) and [acceptance](../../acceptance/workspace/mobile-access.md).

Service login uses Google and/or GitHub OAuth only; at least one complete provider configuration is required. Better Auth owns the OAuth state, callback and cookie flows. A current provider-verified email is required at every sign-in; account registration is open to everyone through the configured providers, with no signup allowlist or registration switch. New accounts have no access to another account's hosts, and host access still requires exact browser approval. The example Caddy deployment manages HTTPS without an email contact setting. Puddle has no email/password login, email delivery or password recovery. The public authentication surface allowlists social sign-in, provider callbacks, session inspection/sign-out and optional authenticator MFA enrolment/verification/recovery codes. Passwordless MFA still gates host registration and relay admission. Different provider identities are never linked implicitly by matching email; account recovery belongs to the original provider. Startup retires legacy password credentials and all existing service sessions/challenges when such credentials are present, preserving provider bindings and host ownership. Email-only accounts require fresh service registration through local/SSH host control. Removing email login and changing the frontend pairing invitation contract bumps remote protocol to 2 and daemon/frontend protocol to 19.0; the host lease semantics are unchanged.

### Why no tmux

Each live runtime has one independent `puddler` owner for its PTYs, output and provider sidecars. The daemon owns application state and adopts those owners after replacement. tmux would duplicate that role with a second session registry that can drift. The "attach from a raw terminal" escape hatch tmux provided is replaced by `puddle attach <session>` (CLI → daemon WebSocket).
