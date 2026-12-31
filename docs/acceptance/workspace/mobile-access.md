# Mobile access acceptance

Remote protocol 5; application protocol 26.0. Run automated checks in isolated homes with fake agents.
Never launch an installed daemon from a coding-agent environment. Deployment and
recovery instructions: [self-hosted mobile access](../../guides/mobile-access.md).

## Automated evidence

- `pnpm test:remote`: real Noise handshakes, host substitution, authenticated
  record tampering, Unicode/order, host invitation consumption and exact device
  approval, expiry/revocation persistence, stale/replayed participation, route
  denials, real Better Auth OAuth callbacks/cookies/MFA session gates, service
  registration replay and account isolation, real HTTP/WS origin checks and live
  sign-out revocation.
- `pnpm test:mobile` after `pnpm build`: real Chromium against temporary HTTPS
  application/service endpoints, the built connector and isolated built daemon
  with a deterministic fake agent. Cover login, fragment removal, exact-key
  approval from desktop Settings → Remote & Sync, QR/link generation, Unicode
  composer input, draft retention through resize/reconnect, desktop revocation/
  disablement and continued local agent access. Browser-level touch gestures cover
  terminal scrollback, SGR mouse reporting, alternate-screen scrolling, tap-to-type,
  and native file scrolling while the surrounding page stays fixed. Image-picker
  coverage verifies exact image bytes across multiple chunks, repeat selection, 4 MiB limits, large-image resizing, acknowledged progress and mid-upload cancellation while terminal input remains usable
  under the production CSP, unsubmitted path insertion and retained composer drafts.
  Header coverage verifies saved desktop project/session order, touch selection from
  the shared title dropdown, archived-session filtering, the home breadcrumb and
  the single-row file toolbar. Five-letter rail labels fit without clipping, rail controls
  use the desktop gold token, file/title bars align with the collapse toggle, and the
  Files return action uses a computer icon.
  Host disclosures collapse without losing cards. Path checks cover current-directory
  and filename prefills, invalid input, nested files, and files outside the project.
  Preview checks cover the eye toggle, Markdown maths/Mermaid and image-heavy pages,
  linked HTML navigation, local styles/scripts/images, script interaction, parent/storage/cookie
  isolation under the production CSP, refresh, image previews and custom host roots.
  An isolated production file fixture uses the deployed CSP to verify PDF canvas painting,
  horizontal switches with larger touch targets, long-press downloads with exact filenames/bytes,
  scrolling cancellation, the 8 MiB limit, and cancellation after a host change.
  Held touch drags select and copy file text and Unicode across terminal rows in normal,
  mouse-reporting and alternate-screen modes; quick swipes still scroll. Revoked browser rows disappear
  from desktop settings while their host records remain revoked. Shared browser cards
  keep approved identities collapsed and pending identities visible; desktop wraps
  the cards in an initially collapsed disclosure.
  An isolated xterm/browser fixture (with an iOS user agent) covers the two-step
  spacebar-trackpad threshold in all four directions, small reversals sending nothing,
  partial movement clearing on typing/release/refocus, spaces and capital letters
  arriving once through native key events, keyless insertions and IME commits arriving once without
  editing the padding, taps reaching mouse-reporting applications, focus retention and
  raising from any key-strip tap, dropping input while inactive and inert highlighted
  diffs. Browser emulation does not establish physical iOS keyboard behaviour.
  A separate UI fixture covers
  in-place registration editing, editable defaults, synchronous UI-client tab opening
  with its challenge prepared before the click, cancellation and quiet polling during sign-in,
  re-enablement, explicit identity-reset confirmation, and registration
  deletion beside the other registration actions with cancellation/error recovery, chevron keyboard toggling, legacy
  settings links and quiet status polling without
  installing a supervisor. This suite requires a locally
  installed Playwright Chromium; no browser download occurs as part of the test.
  A desktop handoff test follows real HTTPS approval/status/redemption across OAuth,
  then starts the built connector under fixture-owned supervision; no OS service is installed.
  Verify that the URL contains only the hash, the private verifier is not persisted,
  redemption is single-use and no browser grant is created by account registration.
- Focused maintenance tests under `packages/connector/test/maintenance/`,
  `packages/daemon/test/security/remote/`, `packages/daemon/test/updates/remote/`
  and `packages/shared/test/host-maintenance.test.ts` cover separate grant migration,
  exact device/peer/account/host binding, fresh private grant checks, expiry,
  revoke/regrant, request bounds, explicit participation, interruption approval,
  redacted public reviews and observation after a lost dispatch reply. Connector
  bridge tests exercise real Noise admission and private child control channels;
  their update executor is a fixture. Profile-access tests keep direct daemon
  `GET/POST /api/host/updates` denied even for the unchanged profile lease issued
  by a maintenance channel. UI tests cover local-only grant controls and shared
  remote update transport. These focused checks do not establish actual process
  replacement; the separate continuity fixture below covers that sequence.
- `packages/daemon/test/updates/continuity/remote-update.test.ts` passed with
  actual bundled daemon, connector and worker, a local TLS relay and real Noise.
  It verifies a lost apply reply, independent completion, retained grant, fresh
  admission and status-only reconnect after daemon/connector replacement, plus
  unchanged runtime/shell PIDs and state. Both release labels use current source,
  supervision is scripted and stage downloading uses an exact local archive/checksum.
  This is process continuity evidence, not native-manager or real-provider acceptance.
- `pnpm test:e2e` and `pnpm test:ssh`: preserve local/SSH foundation behaviour,
  frontend replacement, connection leases and isolated loopback SSH integration.
- The isolated mobile pairing fixture decodes actual QR frames, checks separate
  browser-context identities and confirmation before key creation, camera denial,
  cancellation, backgrounding, timeout and late permission grants. It also checks
  the deployed application camera policy and removal of host creation from Settings.
- `pnpm build:tarball`: bundle/smoke-test daemon and connector against the shipped
  Node/native runtime. `pnpm lint` includes hook order and design-token checks.

Tests demonstrate the covered behaviours. They are not independent security
review, production OAuth-provider acceptance or physical-phone acceptance.

## Deployment and recovery

- In local and SSH Electron windows, use Settings → Remote & Sync to register,
  enable, pair, inspect/approve/revoke browsers and disable. Confirm the window's
  host is the target, secrets do not enter settings/logs, and unsupported older
  connectors request an upgrade. Verify offline disable/revoke and confirmed
  identity reset. Delete enabled and disabled registrations: cancelling preserves
  access, confirming clears settings and revokes that profile’s browsers/invitations while
  agents continue. Confirm the relay row disappears and re-registration leaves one
  current entry. Repeat with the relay offline, then restart the connector without
  a saved config and restore relay connectivity: queued cleanup must finish.
  Disable alone must retain the account row. Remove legacy offline entries with
  Settings → Hosts → Remove, checking cancellation and same-named host isolation.
  With an older relay, keep cleanup queued until upgrade. After deletion, fresh registration must require
  a new sign-in handoff (or CLI code) and new approvals. Older connectors must hide deletion. Test actual
  systemd/launchd enablement on disposable hosts.
- Confirm new desktop settings pre-fill the application/relay addresses. Edit a disabled
  registration in place, cancel to restore saved values, then sign in to replace it.
  Confirm sign-in opens the browser on the machine displaying the UI, including
  from an SSH Electron window, without launching a browser on the remote host.
  Match the request identifier in the external browser and verify OAuth/MFA returns
  to the pending confirmation. Cancel or close desktop settings before confirming:
  no connector must be enabled. Repeat after expiry and with an older/unavailable
  service; surface an error without retrying an uncertain enablement.
- Build the example images from a clean checkout and launch with distinct real
  app/relay HTTPS origins. Confirm only ingress ports are published; the daemon
  remains unreachable directly. Check CSP, framing, MIME and cache headers.
- Complete Google and GitHub login against operator-owned applications; verify
  public signup for unrelated verified provider identities, rejection of unverified
  email claims, optional TOTP and a recovery code. Confirm
  email/password/recovery endpoints return 404 and provider account linking is
  unavailable. With MFA enabled, a fresh social session must not list/register
  hosts, attach pipes or disable MFA until verification completes.
- Use two accounts and two hosts. Attempt cross-account host selection and pipe
  attachment, wrong host pins, expired/reused invitations and wrong-browser
  approval. None may acquire host authority.
- Pair via copyable link on a desktop browser and QR on a phone. Compare the exact
  identity before approval. Lose browser storage, then lose all paired devices;
  confirm recovery requires another paired browser or local/SSH host access.
- Disable locally during a relay outage, restart the connector, reconnect and
  verify old grants remain unusable. Revoke while output is buffered and while an
  HTTP response streams. No undispatched input may execute afterwards.
- Suspend browser/network beyond 45 seconds while leaving the connector online.
  Its host lease must expire; restoring the browser creates a new generation and
  snapshot. No terminal input or session mutation is automatically resent.
- Test systemd boot/linger, launchd login/restart, daemon upgrade/removal and an
  externally managed supervisor. Closing the initiating laptop must not affect
  independent host execution. Reset identity locally and require fresh pins and
  approvals. Verify logs/registry records do not contain credentials/invitations.
- Saturate handshake, connection, request and output limits with slow peers;
  memory remains bounded and local frontend operations remain available.

## Remote host maintenance

The controls are implemented for the standard 0.4.0 release. The encrypted process
fixture passes actual connector replacement with scripted supervision. Native
supervisor and real-provider continuity remain **pending**. Complete and record
the following on disposable hosts; fixture results do not complete those gates.

1. Deploy application 26.0/remote 5 across the frontend, daemon/connector, service
   and app. Upgrade an existing per-profile registration from remote 4: its
   approved browser must retain ordinary access and have no maintenance grant.
   Pair a new browser and confirm it also has no grant. Incompatible older clients
   must fail visibly; do the initial host upgrade through local/SSH access.
2. In local and SSH **Settings → Remote & Sync → Connected browsers**, expand
   the exact approved browser and choose **Allow host maintenance**. Check the
   full identity. Another browser, another profile registration and another host
   must receive no access. Remote paired-browser management must have no grant
   control. Reconnect the granted browser and confirm **Host updates** appears;
   ordinary profile sessions/files remain scoped as before.
3. Open **Host updates** and check daemon/default-runtime versions and aggregate
   running builds. Verify new-window and new-release offers, dismissal within the
   current window, idle status polling every 60 seconds, and status refresh on
   reconnect. Multiple windows must share the host's release catalogue rather
   than create independent GitHub polls.
4. **Prepare runtime software**, **Review impact**, then **Apply update** through
   the encrypted connection. Verify the exact reviewed build becomes the default
   and a newly launched runtime uses it. Existing runtime owners, native refs,
   PTYs and shell jobs must remain unchanged. Runtime inspection/restart remains
   local/SSH-only; this grant must not enable remote restart of a placement.
5. Prepare daemon and combined updates with daemon-owned work in two profiles.
   The remote review must show aggregate impact without exposing other profiles'
   paths, conversations or private receipts. Verify **Interrupt listed work and
   apply** is required and bound to the current review; changed state requires
   another review. A limited or unverified runtime lifetime must block replacement
   without being stopped automatically.
6. Apply through the real connector and actual systemd/launchd updater. Record
   outgoing/replacement daemon and connector identities, selection and adoption.
   Confirm the remote connection drops and reconnects with fresh authority, then
   observes the same operation without replaying it. Verify independently owned
   agents and shell jobs stay alive throughout. Repeat with real supported agent
   providers from a plain-shell, isolated test setup, checking native continuation
   and provider-supported `/clear` and `/fork` flows after reconnection. Record
   provider and platform versions.
7. Revoke maintenance during preparation, review and an asynchronous pre-dispatch
   check. Repeat with device expiry, registration disablement, browser suspension
   beyond the lease deadline and request cancellation. No unaccepted work may
   dispatch. Regranting, including to the same browser, must not revive an old
   request. Ordinary approved browser access may remain after maintenance-only
   revocation. Revocation after accepted dispatch must not kill or replay the
   independent update worker.
8. Lose the response immediately after acceptance, then reconnect. Read status and
   explicitly use **Verify completion** or **Continue recovery** only when offered.
   Test real connector replacement while an operation is pending, not only a
   socket disconnection. No mutation may queue for reconnect or repeat implicitly.
   If the daemon/connector cannot return, verify the remote app offers no offline
   execution path and complete recovery explicitly through local/SSH access.
9. Repeat the grant/revoke lifecycle over a relay outage. Local/SSH revocation must
   remain available. Registration replacement, reset and device reapproval must
   not inherit an old maintenance grant. Inspect the encrypted and public reply
   boundaries for private installer paths, receipts, worker evidence and secrets.

Record results separately for encrypted fixture coverage, actual supervisor and
connector replacement, real providers, and physical-phone use. Leave each category
pending until that exact path has been exercised.

## Physical phones (manual; not established by browser emulation)

- On iOS, pair Safari first, then open the Home Screen app and choose **Pair this
  device → Scan QR code**. Scan a fresh desktop invitation. The app must remain
  open, show the existing naming/host-identity dialogue, and present its own device
  identity for exact host approval. Approve it and verify project access, then
  background-notification delivery. Repeat through Settings and pasted links.
  Deny camera access, stop scanning, close the dialogue during a permission prompt,
  grant permission late, and background the app: no camera may remain active and
  no stale scan may pair a device. Check expired/wrong-service/wrong-app QR codes.
  Confirm web Settings has no Add a host or registration-code form. Redeploy the
  application headers so the app permits its own camera while previews deny it.

Run on current iOS Safari and Android Chrome, recording versions and results:

| Scenario | Required result |
| --- | --- |
| Portrait/landscape; keyboard open/closed | Terminal key strip sits above the keyboard; shared dialogues fit the visible viewport and safe areas |
| IME composition, Unicode, dictation, multiline paste | Native composition remains intact; Send follows terminal paste mode and submits once |
| Direct terminal typing; Escape, Tab, arrows, Enter, Ctrl/Opt/Shift chords | Tapping xterm opens the keyboard; ordinary spaces, deliberate repeated spaces and capital letters arrive exactly as typed; touch controls retain focus and deliver hardware-equivalent sequences; one-shot modifiers clear after use |
| Mobile modifier combinations | With a Codex question awaiting input, tap the strip’s Shift then Left and confirm the question view responds as it does to hardware Shift+Left. Check Shift+Tab, Shift+Enter, Ctrl+Left, Opt+Right and combined modifiers; each tap sends once and clears the highlighted modifier. Repeat arrows with application-cursor mode enabled and with the iOS trackpad. A device-status reply must not clear a pending modifier |
| iOS spacebar trackpad and taps | Hold the keyboard spacebar and slide left/right/up/down in a Claude Code prompt: small movements and reversals do nothing; two native caret steps in a direction send one arrow (up/down through history or rows), including at the start and end of a line, with no jumps. Release the spacebar, type or refocus and check that partial movement does not carry over. Tapping the terminal only focuses it; in an application with mouse reporting the tap reaches it. Predictive-bar words and dictation insert once; Backspace keeps working after Opt+Backspace |
| Rapid terminal key-strip taps | Tap Escape, Ctrl/Opt/Shift and arrows repeatedly; the keyboard stays visible, each tap sends once, and horizontal scrolling sends no key. With the keyboard dismissed, tapping any strip key or the gap between keys raises it |
| Image picker and desktop clipboard image paste | Image button opens the native picker; accepted images appear in the host worktree and their paths are inserted once, without submitting, into the input used last (the composer draft at its caret, otherwise the terminal); originals up to 4 MiB retain their bytes and larger photos fit that limit with a resize notice; progress advances after acknowledgements and cancellation prevents insertion (a final save may leave a completed file); unsupported images fail visibly and selecting the same image twice works |
| Long-press terminal paste | Hold a word or empty input cell to open Copy/Paste; Paste inserts Unicode text once without adding Enter, honours bracketed paste, opens the keyboard, and reports denied clipboard permission; switching hosts or terminals while permission is pending sends nothing |
| Long output and text selection | Terminal remains responsive; hold-and-drag selects Unicode text across rows, Copy writes only on tap, edge dragging scrolls history, and quick swipes remain scrolling; file text supports native selection handles and Copy |
| Terminal swipes, including scrollback boundaries and keyboard open/closed | History scrolls in both directions without moving the page or opening the keyboard; agent-owned mouse/alternate-screen scrolling works; a subsequent tap still opens the keyboard and pinch zoom remains available |
| Long file tree, file contents, session rail, settings and project dashboard | Each surface scrolls independently; gestures at either boundary do not move the surrounding workspace |
| Return to a file or terminal | Scroll two files/agents to different positions, switch projects and reopen each: source, shared previews and terminal replay retain their own progress; PDF zoom remains set and pinching on a later page keeps the touch midpoint anchored |
| Desktop and phone on the same PTY | Active viewer claims size; hidden/background phone does not repeatedly resize |
| Lock/suspend; Wi-Fi to cellular; offline during Send | Draft survives, uncertain outcome is visible, no automatic replay |
| Return to existing runtime after expiry | Fresh admission and canonical snapshot; agent continues on the host |
| Project cards and session rail | Hosts have separate card groups; only the active project’s non-archived sessions appear; tap switches, hold opens details, archive/restore and rail expansion work; the collapsed rail and expanded drawer sit on the left, aligned with the workspace toolbar |
| Mobile switches | New agent switches remain horizontal, their thumb moves between endpoints, tapping a label toggles once, and disabled switches stay inert |
| File downloads | Hold a file row, tap Download, and save/open it using the browser; verify PDF and binary bytes and a Unicode filename, including a custom browse root; scrolling must not open the menu; remote files above 8 MiB explain the limit; leaving the host during a read prevents the save |
| Files and custom paths | Double-tap opens text, Back returns to the same directory, path dialogue starts at the current directory/file, typed file paths open the viewer, and custom host roots and projects without sessions can be browsed |
| Disconnect in settings | Viewer closes without stopping agents; the host stays disconnected until Connect during this visit |
| File previews and change review | Eye switches supported files between source and rendered preview; Markdown maths/diagrams, HTML JavaScript and local assets work; HTML cannot read parent DOM/storage/cookies; image/audio/video/PDF viewers work within the 8 MiB asset cap; changes have no duplicate Changes/Files/Refresh row; each hunk stacks numbered Before/After text with addition/deletion and changed-word highlights in both themes, while source stays inert |
| Breakpoint and project/session changes | Terminal identity and unsent text survive; desktop layout seed stays unchanged |

## Independent review gate

Before describing this deployment as security-reviewed, review the selected
Noise library and standalone adapter, identity storage, channel binding,
record replay/order, challenge deadlines/generations, every allowlisted route,
revocation/recovery and stale-backup behaviour. Inspect application build and TLS
control separately from the relay. A compromised application distributor can
capture plaintext and keys; document that assumption explicitly. Review dependency
updates, OAuth registration/provider recovery, admission limits and metadata retention.

Record actual reviewer findings and physical-device results here when performed;
do not convert an automated test result into a claim that either review occurred.

## Independent registrations per profile

1. On one isolated daemon, create two profiles with separate projects and sessions.
2. Register each profile to a different service account through desktop Settings.
   Pair and approve a browser for each. Both registrations must stay connected.
3. Check each browser’s catalogue, new-session account picker and terminal rail:
   only its own profile appears. Direct requests for the other profile’s project,
   session, file target, settings and terminal must be denied; status, notices and
   session-switch events must not reveal it.
4. Disable, reset or delete the first registration. The second must keep its
   identity, approvals, connection and live terminal. Agents keep running.
5. Start the new connector with a legacy `remote/config.json` and approved devices.
   Its registration disappears, grants become revoked, and the relay record is
   retired (or queued while offline). Neither profile inherits it.
6. Check `puddle --version`: the daemon line includes `c5` when its archive has
   current connector metadata. CLI/desktop compatibility still compares application
   major/minor; compatible release versions need not match.

### Conversation notification previews

1. Update the host, connector, service and app; reconnect an opted-in Home Screen device.
2. Complete a turn in a named conversation. Confirm its name and last assistant output
   appear in the banner. Repeat with the app backgrounded/closed and with it focused.
3. Tap from another session/project, then another host: the exact originating session
   opens. Repeat after closing the app and signing out/back in (ordinary access required).
4. Archive/delete that session before tapping: show an unavailable message, not another
   session. Disable notifications or revoke the browser and confirm new dispatch stops.
5. In desktop and local web, complete a turn, reload the renderer/tab, then click the
   retained notification. Confirm the session opens; also check a closed browser tab.
