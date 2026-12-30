# Slow links, SSH traffic and cached reads

[Back to SPEC](../../../SPEC.md)

**Slow connections**: the daemon negotiates standard WebSocket per-message deflate
before terminal traffic crosses the SSH tunnel. Compression uses level 1, a 1 KiB
threshold, no context takeover in either direction and bounded zlib concurrency;
older clients retain ordinary uncompressed messages. JSON API responses of at least
1 KiB negotiate gzip after authentication, excluding errors, files, SSE and forwarded
applications. The browser bridge propagates socket backpressure independently in
each direction at 256 KiB/64 KiB high/low water marks. No terminal bytes or uncertain
input are discarded or replayed by these optimisations.

On SSH connections the browser estimates link quality from existing reads and
terminal attach times. A new or slow link prioritises workspace restoration and
terminal replay, then session lists and sidebar reads, then preview assets.
Background work yields briefly during input and history requests. Waiting reads
and previews eventually get a turn even during continuous interaction. Two
background reads and one media range can run concurrently, increasing to six
reads and four media requests on fast links. Media ranges target roughly 400 ms
of observed delivery time, bounded between 4 KiB and 1 MiB. Each range re-enters
the queue and checks the same file validator. Leaving a preview cancels queued
and in-progress work. Session-list changes coalesce behind in-flight reads.
Explicit writes, lease participation and file downloads stay outside this queue.

Application 28.39 lets the SSH viewer request the visible terminal plus recent
scrollback first. The daemon splits the pinned xterm serialisation only at
logical line boundaries, carries SGR attributes forward and keeps the entire
alternate screen. The immutable remainder shares a 32 MiB, 128-attachment
budget. Unsplittable, small or over-budget snapshots use ordinary full replay.
Scrolling near the oldest loaded line, restoring a partial viewport or searching
requests older pages serially. A separate parser builds rows for insertion into
the normal buffer, preserving the live cursor, selection and visible text.
Detach and replacement invalidate the snapshot. Fast links retain full replay.

An SSH bridge can also negotiate a per-socket dictionary for repeated live
redraws from one independent terminal attachment. Only output from that
attachment contributes to a delta. The bridge checks and expands it before
delivering normal output to the browser. On slower links the browser forwards
the first SGR wheel report immediately, then batches subsequent reports in order
for up to 100 ms, flushing before other input. Reconnect drops unsent reports.
See `packages/shared/PROTOCOL.md` for compatibility and bounds.

On slower SSH links the terminal estimates scroll velocity, requests up to four consecutive pages per round trip and keeps six recent detached emulators warm. In a fullscreen TUI an exact match to a previously observed vertical scroll can temporarily preview the cached DOM rows while waiting for the real wheel report. Only the live emulator handles input. The next paint or a 450 ms timeout removes the preview.

The SSH bridge reports delivery of sampled output frames. Independent runtime viewers adjust batching between 16 and 300 ms. Eight outstanding samples defer further flushes, with bounded buffers and canonical recovery on overflow. Sparse redraws can send only their changed region. The bridge reconstructs all terminal bytes before forwarding them.

SSH windows retain the last screen locally while reattaching. For up to one minute the controller observes missing output for 32 detached views, each up to 64 Ki UTF-16 units, using the existing event stream. Exact runtime connection, generation, segment, placement, geometry, output offset and history cursor must match after fresh admission. Reattachment transfers the remaining immutable history to the new socket. Missing evidence, expiry or overflow falls back to canonical replay. Concurrent viewers use canonical replay. The browser marks the old history origin before applying a continuation so a clear while detached cannot revive stale lines. No input or viewer authority survives detachment.

SSH initial project detail includes profile navigation and settings, seeding empty query entries without replacing newer data. Project and host-wide session lists use a compact columnar view and keep provider metadata on the ordinary session detail endpoint. Session records remain in memory only.

SSH sidebar queries reuse recently checked trees and Git metadata across switches. Up to 64 non-recursive filesystem watches across the daemon monitor active session roots and Git metadata. Confirmed subscriptions use a 45-second safety poll for deep edits, worktree links and lost notifications. Unwatched and override roots retain ordinary polling.

Slow SSH media viewers and Markdown images can display a temporary JPEG while loading the original. Eligible images and videos use host FFmpeg, and PDFs use pdftoppm when installed. Two decoders at most receive bounded pipe input with a 2.5-second deadline and a 24 KiB output limit. Only full bytes reach the viewer or download path.

On supporting POSIX clients, project restore warms an independent noninteractive OpenSSH connection over a private Unix socket for larger worktree requests and forwarded applications. Terminal and control traffic stay on the primary. The second connection requires a trusted host key and matching live daemon instance. Unsupported or unavailable secondary paths leave new requests on the primary without delaying startup or retrying writes. Bulk traffic yields during terminal interaction according to measured transfer rate.

CLI and desktop check an idle SSH forward's local port binding without opening a forwarded channel each second. Startup and reconnection still require an end-to-end readiness probe. The primary SSH master carries private control traffic and any forwards without an available independent connection, so Puddle negotiates compression per payload and leaves OpenSSH compression to the host configuration. On SSH hosts with gzip, the embedded bootstrap installer also travels compressed and is fully decompressed before execution. Release tarballs already travel compressed.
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
acceptance. The headless `web/test/performance/terminal-history.browser.mjs`
check compares paged and complete xterm buffers after live output and verifies
viewport and selection stability while older pages arrive.
