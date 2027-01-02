# Shut down

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower. The numbers this document gives for the two branches before they were joined on 2026-12-08 did not change.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

One deliberate action that stops everything Puddle runs on a host. Closing Puddle does not change.

## 1. Why

On 2026-12-08 the owner first asked that closing Puddle offer to stop everything, because daemons were left running on his machine. A design followed that put a question on every close path, a two minute wait after the last browser tab and a keep-running setting. He replaced it the same day:

> on close, everything should continue running in the background like normal but there should be a button where we can shut everything down with the options and info you gave

So nothing is added to closing a tab, to Ctrl+C, to `puddle kill` or to closing the desktop window. There is one Shut down action. It shows what is running and what stopping costs, and then stops the sessions, the daemon and remote access. What he was shown, and where each part went:

- **Stopping a session that is mid-turn.** Kept, as the one question in the dialog. The working sessions are named, and pressing Shut down is the yes. A separate switch was dropped because nothing sensible happens when it is off (see 4).
- **Start at login is left alone, with turning it off as an option.** The default is built in P1: the service stays installed and stopped. The option is package P2 and needs one answer from him first (see 5).
- **The stop is the reviewed stop.** Kept. Nothing is killed blindly, no transcript is lost and a stopped agent session can be resumed.

Because everything keeps running after a close, idle cost matters more. Package L8 of `docs/roadmap/responsiveness.md` covers it.

This design came from a read-only pass on 2026-12-08: three readers mapped the code, one wrote the design, two reviewers attacked it with sixteen findings, and the design was revised against each. The maps and findings are kept outside the repository. Every file reference below was read at `9c1343c2` and must be checked again before it is relied on.

### Where the owner will meet it

The owner's own machine is Windows. P1 covers hosts supervised by systemd or launchd and the SSH-attached fallback. A host installed with `nohup` or no supervisor, which includes a WSL distribution without systemd, gets the action in P4. Native Windows gets it in P5 on the `windows-native` branch. Until those land the entries are hidden there, and that is the gap that matters most to him.

## 2. Design

### 2.0 What is not changed

No close path changes. A builder must not add a prompt, timer, setting or stop to any of these:
- Ctrl+C or SIGTERM in a foreground launch (packages/cli/src/cli/run.ts:91-105, 480-488). The farewell text stays "sessions keep running".
- puddle kill (run.ts:229-274), puddle refresh (run.ts:130-200) and puddle list (run.ts:203-226).
- Closing a browser tab.
- Closing the last desktop window (packages/desktop/src/main.ts:1378-1385) and the desktop File menu's Refresh Connection.
- The SSH-attached fallback, where closing the frontend stops the attached daemon (packages/cli/src/lib/connection/attached-daemon.ts:51-84).
No new CLI command is added. Section 7 of `docs/roadmap/responsiveness.md` as first written, which asked a question on every close path, is replaced by this design.

### 2.1 The action

There is one deliberate action, "Shut down", built on one engine in packages/cli/src/lib/host/shutdown/ so both shells reach it. The CLI frontend gateway serves it at /frontend/shutdown to the browser and the desktop app.
- The live daemon reviews and stops the runtime owners through the existing reviewed stop, over the private host-control channel.
- A new verb of the selected host helper stops the connector and daemon services from outside the daemon, the way --start-daemon starts them (packages/cli/src/lib/installation/host/start.ts:16-37, packages/daemon/src/host/installation/entry.ts:17-118).

### 2.2 Where it is offered

All three entries open the same dialog:
- Settings, Host: a final block after Auto-resume (packages/web/src/features/settings/sections/host.tsx:149-161), with the title "Shut down", one sentence ("Stops every session, the daemon and remote access on this host.") and one compact button "Shut down…".
- The command palette Actions group, as "Shut down Puddle…", next to "Refresh connection" (packages/web/src/features/palette/CommandPalette.tsx:200).
- The host identity menu, as a separated item below "Host updates" (packages/web/src/components/identity-menu-content.tsx:37-43).
Nothing is added to the header tray (HUMANS.md:27-29).

The entries are shown only when all of these hold:

- browserTransport() is null, as RevealInFileManagerItem does (packages/web/src/features/explorer/RevealInFileManagerItem.tsx:10-19). The remote and mobile app never shows it.
- The cached /api/version protocol supports application 28.66 through supportsApplicationFeature (packages/shared/src/protocol.ts:413-423).
- The frontend's status reports daemon_stop as service or attached. On nohup and none hosts the entries are hidden until P4 (open question 2). /frontend/status gains this field so the entries need no extra read.

### 2.3 The dialog, top to bottom

Shared Dialog (components/ui/dialog.tsx), recipes.ts and Disclosure (components/ui/disclosure.tsx), with the standard fade and slight growth and reduced motion respected (HUMANS.md:50-62).

It opens at once from what the browser already holds: every session on the host from ['sessions','all'] (packages/web/src/lib/queries/queries.ts:149-157), profile names from useProfiles, and the shared host-updates status query. It then makes exactly one read, GET /frontend/shutdown, whose answer refines the dialog in place. While it is pending, one muted line says "Checking what is running…" and Shut down stays disabled, because it needs the review's fingerprint.

a. Title: "Shut down Puddle on <host label>".
b. Working now. This is the one question. It names, by title and project:
   - agent sessions with status running or starting (packages/shared/src/api/agents/sessions.ts:65-72), under the line "Stopping a session mid-turn loses the unfinished turn. Its conversation is kept and you can resume it from the sidebar."
   - terminal sessions with a foreground agent hint, detected_agent_type (sessions.ts:104), under the line "The agent running in this terminal is stopped. Resuming the terminal opens a fresh shell, not that agent's conversation."
   Pressing Shut down is the yes. Cancel is the no. There is no switch.
c. Running. Each other live session by name: agents at their prompt, terminals, and huddles with their lifecycle ("armed: its triggers stop firing", from packages/shared/src/api/huddle/execution.ts:42). Current-profile sessions are shown open, other profiles' sessions sit in one collapsed Disclosure grouped by profile name, which is honest because a local or SSH lease is host-wide. If any terminal is live, one line: "Commands running in terminals are ended and not restarted."
d. Also stops. Counts of daemon-owned work (notebook kernels, running puddlang programmes, compilation watches), "interrupted and not replayed". If the connector runs: "Remote access stops until Puddle next starts."
e. Afterwards.
   - "Stopped sessions stay stopped. Resume any of them from the sidebar when you want it back. Agent conversations resume where they were saved. Huddles stay stopped until you start them."
   - systemd: "The system service stays installed and stopped. It starts again at the next boot or launch."
   - launchd: "The launch agent stays installed and stopped. It starts again at the next login or launch."
   - attached: "The daemon stops with this connection and starts at the next launch."
f. Footer: Cancel, and Shut down. There is exactly one confirmation.

Refusals replace (b) to (f), with only a Close button:

- update_in_progress: "An update is being applied. Shut down after it finishes." Shown at once when the cached host-updates status shows a dispatched operation that is not terminal, which is exactly the criterion the helper uses (2.4, step 0).
- busy: "Puddle is preparing an update. Try again shortly."
- removal_in_progress.
- shutdown_in_progress, with the extra button "Cancel the earlier shut down", which sends abandon for that attempt (only before its services step has begun).

When nothing is running, (b) to (d) are replaced by "Nothing is running." and Shut down stops the daemon and connector at once.

States after confirming:

- Stopping. A short step list ticked as each completes: Sessions, Remote access, Daemon. While shown, GET /frontend/shutdown?attempt=<id> is read once a second. That is the only polling and it ends at a final state.
- Stopped. "Puddle is stopped on <host>." It lists what stopped, repeats the Afterwards lines, and has one primary button, "Start Puddle" (2.7).
- Incomplete. It names each survivor and why, using the wording in 2.6, says survivors were left running and never killed, and that the daemon and remote access were left running so they stay visible. Buttons: "Shut down again", which opens a fresh review, and Close.

### 2.4 Stop sequence

Persistence comes before every irreversible step. A lost reply is observed and never resent.

**Step 0, at confirm, in the CLI engine.**

- The browser has generated attempt_id, a uuid, and POSTs {review_id, fingerprint, attempt_id, consented}. consented is the exact list of session ids shown in (b).
- The engine runs the helper's read-only preflight, --inspect-shutdown --attempt <id>. It takes the update coordinator and execution claims and the installation lock non-blockingly and releases them. A busy coordinator claim answers busy. It checks, with startSelectedDaemon's criterion (packages/daemon/src/host/startup/daemon.ts:54-65), not the stricter removal guard (packages/daemon/src/host/removal/guard.ts:50-58):
  - requireNoHostRemoval and the purge record
  - the current ledger operation: refused only when it has a dispatch_id and is not terminal, or its update worker or recovery workers have not ended. A staged or approved undispatched update does not refuse.
  - the supervisor marker and service manager
  - that ~/.puddle/shutdown/attempts/<attempt_id>.json does not exist
  A refusal ends the attempt as refused before anything is stopped.
- The engine opens its own HostConnection for the attempt, independent of the browser request, after checking frontend authority is ready. The browser request's AbortController (packages/cli/src/lib/serve/ui-server.ts:137-153) applies only until the daemon accepts. The engine sends stop-sessions on its own channel and keeps the POST open until the daemon answers accepted. Only then does the gateway answer 202 {attempt_id}. A revocation or a closed browser request before that answer closes the channel, and the daemon refuses an unaccepted command (packages/daemon/src/security/control.ts:94-103).

**Step 1, sessions, in the live daemon, through host control {action:'stop-sessions'}.**

1. The daemon re-reviews. A different inventory or fingerprint is answered changed and the dialog reopens its review in place.
2. It creates the attempt in daemon memory (attempt_id, consented set, one outcome per reviewed owner, all 'planned'), replies accepted, and runs the rest in the background, one owner at a time: huddles first, so a huddle cannot send an ask into an agent being stopped, then agents, then terminals.
3. From acceptance on, the loop's authority is attempt-scoped: the attempt exists, is not abandoned, and the daemon is not closing. It does not use the channel's participating() (control.ts:77), so the engine's channel closing does not make RuntimeControls.check (packages/daemon/src/runtime/controller/controls.ts:75-77) or the huddle stop wait (packages/daemon/src/runtime/huddle/controller/controls.ts:400-401) throw for later owners.
4. For each owner:
   a. Re-read live(). If the owner's binding is gone and its session is exited after a stop request (for example after huddle stop-owned cleanup), record 'stopped' and continue.
   b. Set the outcome to 'started'.
   c. Call RuntimeControls.stop(session, authorised, review) (controls.ts:205-245) or HuddleControls.stop (huddle controls.ts:386-417). The review callback recomputes inspectSessionRemoval or inspectHuddleRemoval (packages/daemon/src/host/removal/runtimes/inspection.ts:42-97) and requires the reviewed fingerprint. It also refuses, with reason 'unconsented_work', any agent session whose status is running or starting, and any terminal with a current agent hint, whose id is not in the consented set. The runtime fingerprint does not cover turn status (inspection.ts:21-39 digests runtime state, not session status), so this check is what stops a turn started after the review from being lost silently.
   d. RuntimeControls.stop persists runtime_stop_requests before its single send (packages/daemon/src/db/stores/runtimes.ts:182-200). Huddle stop persists consumption first (runtimes.ts:210-229). A lost acknowledgement is observed, not resent (controls.ts:221-226).
   e. On success, record the killed event as SessionService.kill does (packages/daemon/src/sessions/service.ts:1385) and set 'stopped'. On failure, set 'not_stopped' with a reason and never retry within the attempt.
5. When every outcome is stopped, the daemon raises a launch fence in memory: RuntimeLauncher refuses new launch intent with 409 host_shutting_down. It then waits for launches already in flight to settle and re-reads live(). If live() is empty, phase becomes 'sessions_stopped'. Otherwise each new owner is reported as 'launched_during_shutdown', phase becomes 'incomplete' and the fence is lifted.
6. Otherwise phase becomes 'incomplete'. The daemon is not stopped.
The fence has no timer. It is lifted by abandon, by an incomplete result, or by the attempt's engine channel closing, before or after services-stopping. After services-stopping it is otherwise held until the daemon exits. (Changed 2026-12-08, see Deviations.)

**Step 2, connector and daemon. Runs only when step 1 reports sessions_stopped.**

1. The engine sends {action:'services-stopping', attempt_id}. The daemon records it and broadcasts WS {t:'host-stopping', attempt_id}. This is the only point the notice is sent.
2. The engine runs the helper verb --stop-services --attempt <id> over transport.exec. The helper:
   a. acquires the update coordinator and execution claims and the installation lock, and repeats the step 0 checks and the selected release
   b. inspects the connector with inspectConnectorManager (packages/daemon/src/updates/preflight/connector.ts:30), inspectRunningService and prepareServiceReplacement for component 'connector', mirroring connector.ts:129-141, and the daemon's own service from the pid in runtime.json for component 'daemon'
   c. writes a HostActionWriter journal (packages/daemon/src/host/installation/action-writer.ts) at ~/.puddle/shutdown/attempts/<attempt_id>.json, mode 0600, at most 16 KiB. The constructor refuses an existing path (action-writer.ts:25-30), which is why the path is per attempt. It records the attempt_id, the kernel boot identity from readHostBootIdentity (packages/shared/src/node/installation/boot.ts:9), the two recorded HostServiceReplacement values and the actions stop-connector, stop-daemon and restore-connector, with the connector actions omitted when it is absent. It then atomically writes ~/.puddle/shutdown/latest.json naming this attempt, and deletes attempt journals beyond the newest eight whose restore-connector is not planned.
   d. runs each action through run(), which persists 'started' before the command:
      - stop-connector: stopServiceForReplacement (packages/daemon/src/host/supervision/replacement.ts:66-81) issues one systemctl --user stop or launchctl bootout, then serviceIsStopped (packages/daemon/src/host/supervision/stopped.ts:80-101).
      - stop-daemon: the same, then acquire the daemon-controller claim as proof the daemon drained and released it (packages/daemon/src/daemon.ts:1113-1121), and release it at once.
   e. releases all claims and prints a bounded JSON result.
   A lost helper reply is observed with --inspect-shutdown --attempt <id>, which reads the journal and probes serviceIsStopped. It never runs another stop.
3. If step 2 fails, the engine sends {action:'abandon', attempt_id}. The daemon lifts the fence and broadcasts {t:'host-stopping-cancelled', attempt_id}. If that reply is lost, the fence stays until the attempt's engine channel closes or the daemon exits.

Supervision cases:

- systemd and launchd use the steps above.
- Attached (daemonLifetime 'frontend'): step 2 calls the existing AttachedDaemon.stop after first setting a new suspended flag, so ensureRunning (attached-daemon.ts:39-49, called from packages/cli/src/lib/connection/connect.ts:109) refuses until the owner presses Start Puddle.
- nohup and none: not offered (2.2).

**Step 3, report.** The engine holds the result in frontend memory and serves it through GET ?attempt. On success it sets stopped_on_request on /frontend/status and pauses its own HostControlClient re-establishment with a new pause() and resume() (packages/shared/src/node/host-control.ts:128-133). The result lists sessions, connector and daemon stopped, and each survivor with its reason.

Guarantees:

- Nothing is killed blindly. Only the reviewed owner stop and one service-manager stop are used, and no stored PID is signalled.
- No transcript is lost. Owners with unsaved persistence carry the blocker 'unsaved' and are not stopped, and native transcripts are never touched.
- Agent sessions stay resumable with their native conversation: a clean stop leaves them exited (packages/daemon/src/runtime/controller/reconcile.ts:559-566) and resume reuses the conversation (service.ts:1003-1021). Terminal sessions resume as a fresh shell. An agent that ran inside a terminal is not restored, and the dialog says so before he confirms.
- Nothing is resumed automatically. A shut down session stays exited until he resumes it, exactly as any explicit stop today (reconcile.ts:579-586, daemon.ts:842-849).
- An unfinished update is never interrupted (step 0 and step 2a).

### 2.5 Wire shapes (application 28.66 when planned, additive minor)

New file packages/shared/src/api/connection/host-shutdown.ts, exported from the package entry:
- hostShutdownBlockerSchema: enum unavailable, unsaved, stop_pending, huddle_cleanup.
- hostShutdownOwnerSchema, strictObject:
  - session_id, profile_id, project_id
  - kind: sessionKindSchema
  - title: string up to 256, nullable
  - status: sessionStatusSchema
  - working: boolean (an agent running or starting, or a terminal with an agent hint)
  - agent_hint: string, nullable
  - huddle_lifecycle: enum stopped, armed, interrupted, nullable
  - blocker: nullable
- hostShutdownReviewSchema, strictObject:
  - availability: enum ready, refused
  - refusal: enum update_in_progress, busy, removal_in_progress, shutdown_in_progress, nullable
  - pending_attempt_id: uuid, nullable (set with shutdown_in_progress)
  - review_id: uuid
  - fingerprint: string up to 128
  - owners: at most HOST_REMOVAL_RUNTIME_LIMIT
  - daemon_work: kernels, programmes, compilations, terminals as non-negative integers
  - supervisor: enum systemd, launchd, nohup, none, unknown, from readSupervisorMarker
  - connector: enum absent, running, stopped, unknown
- hostShutdownCommandSchema, discriminated on action:
  - {action:'review'}
  - {action:'stop-sessions', review_id, fingerprint, attempt_id, consented: session ids, at most HOST_REMOVAL_RUNTIME_LIMIT}
  - {action:'status', attempt_id}
  - {action:'services-stopping', attempt_id}
  - {action:'abandon', attempt_id}
- hostShutdownReplySchema: review, or attempt {attempt_id, phase: stopping, sessions_stopped or incomplete, owners: [{session_id, outcome: planned, started, stopped or not_stopped, reason}]}, or error {code: rejected, unavailable, failed, busy or changed}.
- Owner reason enum: unconsented_work, stop_unconfirmed, unsaved, unavailable, stop_pending, huddle_cleanup, changed, launched_during_shutdown.
- frontendShutdownReviewSchema: the review plus daemon_stop (enum service, attached, unsupported).
- frontendShutdownRequestSchema: strict {review_id, fingerprint, attempt_id, consented}.
- frontendShutdownProgressSchema: {attempt_id, phase: checking, stopping_sessions, stopping_connector, stopping_daemon, stopped, incomplete or refused, stopped: [{what: session, connector or daemon, session_id optional}], not_stopped: [{what, session_id optional, reason}]}. Its reason enum adds service_unconfirmed, service_reply_lost, update_in_progress, busy, removal_in_progress and unsupported_supervision.
- hostShutdownServicesResultSchema: private helper output, never sent to a browser.

Existing schemas that change:

- controlRequestSchema and controlResponseSchema (packages/shared/src/api/connection/connection-auth.ts:31,50) gain {t:'host-shutdown', request_id, command} and {t:'host-shutdown-result', request_id, result}.
- frontendStatusSchema (connection-auth.ts:88-92) gains optional stopped_on_request: boolean and optional daemon_stop.
- WS server messages (packages/shared/src/ws/messages.ts) gain {t:'host-stopping', attempt_id} and {t:'host-stopping-cancelled', attempt_id}.

Version: PROTOCOL_VERSION moves to 28.66 with its comment line, following PROTOCOL.md. No runtime protocol change and no database migration. Older daemons: the engine checks supportsApplicationFeature against 28.66 before any control call and the browser hides the entries. Older browsers drop the unknown WS types, which a test confirms.

### 2.6 Authority

- The daemon part is reachable only through the private host-control socket (packages/daemon/src/security/control.ts). Admission is participating && authority.profile === undefined, the host-update condition at control.ts:107. A remote profile lease is refused. After acceptance the loop uses the attempt-scoped authority of 2.4, step 1.3, which only that admission can create.
- host-shutdown is not part of HostMaintenanceCommand, so the remote maintenance bridge cannot carry it.
- No /api route is added. The connector refuses non-/api paths and anything outside its table (packages/connector/src/policy.ts), and the daemon denies by default (packages/daemon/src/security/profile-access.ts:105-111,251-252).
- Denial tests: /api/host/shutdown and /frontend/shutdown refused by connector policy (beside connector/test/authority.test.ts:64-65), /api/host/shutdown 403 for a remote profile (beside daemon/test/security/profile-access.test.ts:164-166), host-shutdown on a profile-scoped channel answered rejected, the maintenance schema rejecting the action, and the WS profile filter dropping both new types (profile-access.ts:98-100).
- /frontend/shutdown sits behind the exact Host and Origin check (packages/cli/src/lib/serve/ui-server.ts:90-91) and browser authority (ui-server.ts:112-118), allows one mutation at a time, and rechecks frontend authority after every await before acceptance.

Survivor wording:

- unconsented_work: "<name> started working after you reviewed. It was left running."
- stop_unconfirmed: "<name> was asked to stop but has not confirmed. Its conversation is saved. Check it, then shut down again."
- unsaved: "<name> is still saving. It was left running."
- unavailable: "<name> could not be inspected. It was left running."
- huddle_cleanup: "<name> has agents whose stop is not confirmed."
- launched_during_shutdown: "A session started during shut down. It was left running."
- service_reply_lost: "The stop was sent but not confirmed. Puddle will not send it again."

### 2.7 What the owner sees afterwards

- This window shows the Stopped state. When it is closed, a calm strip replaces the connection banner: "Puddle is stopped." with "Start Puddle". It does not say "Connection to the daemon lost" (packages/web/src/features/shell/ConnectionBanner.tsx:62-75).
- Other windows received host-stopping. When their socket then drops, they confirm once before showing the strip: one GET /frontend/status of their own frontend. If upstream is ready, they reconnect as normal and forget the notice. A host-stopping-cancelled clears the notice. A window that missed the notice reads stopped_on_request in the same single status read.
- In a stopped window, the WS manager suspends reconnection (a new suspend() and resume() in packages/web/src/lib/transport/ws.ts, consulted by scheduleReconnect at ws.ts:557-577) and React Query is held offline through onlineManager. Nothing polls.
- Start Puddle first makes one GET /frontend/status?probe=1. With stopped_on_request set, the frontend then makes one HostControlClient establishment attempt and answers. If upstream is ready, the window resumes the socket and queries, and the frontend resumes its client, without a refresh. Only when the daemon is really down does Start run the existing refreshController.refresh() (packages/web/src/lib/transport/frontend-refresh.ts:35-69). The same single probe runs when a stopped window becomes visible, at most once per 30 s, so a daemon started elsewhere is noticed without polling.
- Nothing relaunches by itself. Supervised services do not apply Restart= after an explicit stop, the attached lease is suspended, and this frontend's host-control loop is paused (other frontends' loops are P3).

### 2.8 Next launch

- The daemon starts through the existing --start-daemon (packages/daemon/src/host/startup/daemon.ts:31-106), unchanged up to its start command at daemon.ts:97-98.
- Connector restore runs after that start command, inside the same exclusion, and never fails the launch. It reads latest.json and that attempt's journal. If restore-connector is planned:
  - when the boot identity differs from the recorded one, it is marked finished as not needed, because boot or login started the enabled connector
  - when the connector is running, or its definition changed, it is marked finished as not needed and reported
  - otherwise the action is persisted started and startReplacementService (replacement.ts:84-118) runs once. Its errors and a lost reply are reported in the helper's result and never retried.
  Each attempt has its own restore-connector state, so a second shut down restores again.
- Sessions stay exited. He resumes the ones he wants from the sidebar. Agent conversations reopen at their prompt, and the turn lost mid-turn is not replayed. Automatic resumption after a shut down is not built (open question 1).

### 2.9 Windows

Corrected 2026-12-08, as built in P5a to P5c (application 28.74). The first draft of this section asked for a `windows` value in the review enum, a connector restore through `start-connector` and a running supervisor afterwards. None of those was built, for the reasons in Deviations.

The same engine applies, on a local Windows home only. SSH to a Windows host is refused.
- Owner stops go through the ordinary reviewed runtime stop. `stop-runtime` is never used, because it ends by handle after 20 s.
- Service stops go through the supervisor's own verbs, journalled in a format 2 journal before each send: `stop-connector` when the supervisor parents the connector, `stop-daemon` with the supervisor's stopped reply, the free controller claim and the absent host pipe as proof, then `stop-supervisor`, the supervisor's own `shutdown`, proven by its pid and creation time ending and its pipe going absent. A lost reply is observed and never sent again.
- The supervisor exits too, so nothing of Puddle stays running. On a task home the logon task is left as it is and starts Puddle at the next sign-in. On a detached home nothing starts it until the owner opens Puddle or presses Start Puddle.
- There is no connector restore on Windows. The supervisor starts its connector from its marker when it starts.
- The daemon's review enum is unchanged and reports the supervisor as `unknown`. The helper result carries `windows_task` or `windows_detached`, which the CLI copies into the frontend-only `windows_start` (`sign_in` or `launch`).
- A supervisor that does not exit after the daemon stopped gives `incomplete` with the daemon in `stopped`. The dialog says so, kills nothing and offers Start Puddle. While that supervisor still answers as stopping, the daemon's start is refused, so a failed Start there says to wait and try again or sign out, not to run `puddle refresh`. A supervisor that has closed its pipe but not exited does not block a Start: a new one starts beside it.
- The dialog says that programs an agent opened in their own window or in the background may keep running, because Puddle puts no session in a job object and its console reap ends only what is attached to the session's console.
- Removal is unrelated.

These five decisions were not made by the owner, and each can be overruled: the review enum stays unchanged, the supervisor exits, there is no connector journal entry or restore, the logon task is left alone, and the dialog keeps the note about programs outside the console.

## 3. Work packages

In order of building. P1 is useful by itself. After it, P4 and P5 come before P2 and P3, because they are what puts the action on the owner's own machine.

**P1. Shut down for systemd, launchd and SSH-attached hosts. Safe and useful by itself. Browser check: yes.**

Shared:

- packages/shared/src/api/connection/host-shutdown.ts.
- controlRequestSchema, controlResponseSchema and frontendStatusSchema in connection-auth.ts, and both WS messages in packages/shared/src/ws/messages.ts.
- PROTOCOL_VERSION 28.66 with its comment line.
- pause() and resume() on HostControlClient (packages/shared/src/node/host-control.ts).

Daemon:

- packages/daemon/src/host/shutdown/review.ts: the review from runtimes.live, inspectSessionRemoval and inspectHuddleRemoval, at most four concurrent inspections as in HostRuntimeRemoval.review, a 3 s deadline after which an unanswered inspection becomes 'unavailable'. Session rows, status and agent hints, the marker file, connector socket state, and count accessors for kernels, programmes and compilations. It never spawns a process.
- packages/daemon/src/host/shutdown/attempt.ts: the in-memory attempt, the step 1 loop with attempt-scoped authority, the consent check, killed events, the launch fence with in-flight drain, services-stopping, abandon and both broadcasts.
- packages/daemon/src/security/control.ts: the host-shutdown branch.
- packages/daemon/src/runtime/lifecycle/launcher.ts: honour the fence.
- packages/daemon/src/daemon.ts: composition.
- packages/daemon/src/runtime/transport/connections.ts: reset retryMs before schedule() when a disconnect follows a recorded stop request, so retirement is seen on the first 1 s retry.
- packages/daemon/src/host/shutdown/services.ts and entry.ts: --inspect-shutdown and --stop-services, the per-attempt journal, latest.json and bounded retention.
- packages/daemon/src/host/startup/daemon.ts (or a sibling module it calls after the start command): connector restore.

CLI:

- packages/cli/src/lib/host/shutdown/engine.ts: preflight, the attempt's own HostConnection, acceptance before 202, step 2, abandon, the result and the probe.
- packages/cli/src/lib/serve/shutdown.ts, wired in ui-server.ts next to /frontend/updates, plus stopped_on_request, daemon_stop and ?probe=1 on /frontend/status.
- The suspended flag in attached-daemon.ts.

Web:

- web/src/features/host-shutdown/: ShutdownDialog.tsx, queries.ts (retry false, staleTime 0, gcTime 0 as RuntimeDialog), the stopped store and StoppedStrip.tsx.
- The Settings block, palette entry and identity menu item.
- ConnectionBanner defers to the stopped store. ws.ts gains suspend() and resume().

Tests:

- Daemon: the review never spawns (injected runner that throws). Stop intent persisted before send. A lost acknowledgement is not resent. The loop finishes every owner after the requesting channel closes. A session that starts a turn after review, or a terminal that gains an agent hint, is refused as unconsented_work. An unsaved owner is retained. An inventory change is answered changed. Ten sequential stops each confirm within 15 s. The fence refuses launches, drains an in-flight launch into launched_during_shutdown, has no timer, and lifts on abandon or engine channel loss before services-stopping. host-stopping is sent only on services-stopping, and host-stopping-cancelled on abandon.
- Helper: refuses a dispatched unfinished operation and a live worker, accepts a staged undispatched one, answers busy on a held coordinator claim, refuses a removal record, refuses an existing attempt journal at step 0. A second attempt after a successful first succeeds. Journal written before each stop. A lost reply observed without a second stop. Controller claim proof. Connector restore: runs once, skips after a boot change, skips a running connector or changed definition, never fails the daemon start.
- Authority: the denial tests in 2.6.
- CLI: 202 only after acceptance, a browser close before acceptance leaves nothing stopped, one mutation at a time, authority rechecked, 503 without detail on loss, probe resumes a paused client once.
- Web: dialog state from cached sessions, including terminals with agent hints.
- Browser: a preview script under packages/web/test/dev opens the dialog with sample sessions and checks it renders within the popup budget of responsiveness.md section 4 before any read resolves, and captures review, stopping, stopped, incomplete and refused states in light and dark.

Documentation, same commit: SPEC sections 10, 12 and 6. CHANGELOG Frontend Added (Shut down), Daemon Added (reviewed host shut down), Daemon Fixed (sequential stop confirmation). One CLAUDE.md convention line on Shut down's authority and the not-a-close-path rule. docs/acceptance/shutdown.md: manual systemd, launchd and SSH-attached runs, a real agent mid-turn stopped then resumed with its transcript intact, a second shut down after relaunch. docs/roadmap/responsiveness.md section 7 and its budget row replaced.

**P2 (only if the owner asks). Stop start at boot or login. Browser check: yes.**
- Worded per supervisor: "Don't start Puddle automatically at boot" on systemd and "at login" on launchd, default off.
- Helper actions disable-connector and disable-daemon, journalled before the stops: systemctl --user disable (never linger) or launchctl disable gui/<uid>/<label> (not built anywhere today).
- Whether the next explicit launch re-enables is decided by the owner first (open question 3).

**P3. Other frontends stop retrying. Browser check: no.**
- The control open message gains optional notices: true. The daemon sends host-stopping and host-stopping-cancelled on those sockets.
- HostControlClient pauses on host-stopping, resumes on cancellation and on the explicit probe of 2.7. No time-based resume.
- Tests: an old client without notices is unaffected. A paused client opens no channel until probed.

**P4. nohup and none hosts. Browser check: no.**
- A POSIX host-control daemon shutdown, as windows-native S4-4 added for Windows, used only when the marker is nohup and the pid in runtime.json matches puddled.pid, with the controller claim as proof.
- --start-daemon learns to start a nohup daemon (inspectHostServiceManager throws on these hosts, packages/daemon/src/host/supervision/inspection.ts:20-25).
- Then the entries are shown on these hosts.

**P5. Windows, as in 2.9. Built as P5a (the helper verbs), P5b (the CLI) and P5c (the web, the end-to-end test and the documents).**

## 4. Decisions

These were not made by the owner. Each can be overruled.

- **No switch for sessions that are mid-turn.** He was shown "stop sessions that are mid-turn, on by default". With the switch off there are two choices, wait for them or stop nothing, and neither is a shut down. The dialog names the working sessions instead, and Cancel is the way to keep them.
- **No `puddle stop` command.** He asked for a button. The engine lives in `packages/cli/src/lib` so a command can be added later in a few lines.
- **Sessions stay stopped after a shut down.** They do not come back by themselves at the next launch, and never at a boot or login. He resumes the ones he wants. See open question 1.
- Survivors keep the daemon and connector running, so they stay controlled and visible. The alternative, stopping the services anyway, would hide the failure and leave final state uncommitted.
- The daemon part runs over private host control, not an /api route, so a remote lease or connector cannot reach it structurally.
- Placement: the end of Settings Host, the palette and the identity menu. No header or desktop menu entry (HUMANS.md:27-29).
- Progress is read once a second only while Stopping is shown. A WS stream is not used because the daemon disappears during the sequence.
- Owners stop in the order huddles, agents, terminals, so huddles cannot ask into agents being stopped.
- Stop-requested disconnects reset the discovery backoff, otherwise sequential stops time out (on `windows-native`: docs/acceptance/windows-native.md:856-861, connections.ts:95).
- The connector is restored once at the next explicit launch, because a stopped installed connector blocks daemon updates (connector.ts:74-101,143-148) and the dialog promises remote access until Puddle next starts.

### Review notes

The sixteen findings and what the design did with each.

1. Accepted: the loop died with the request channel. ui-server.ts:141 aborts on response close, frontend.ts:218 and 227 close the child channel, control.ts:77 ties participating() to the socket, and controls.ts:76 throws when the closure is false. The 202 now follows the daemon's acceptance, the engine uses its own channel, and the loop uses attempt-scoped authority.

2. Accepted: a fixed journal path breaks the second shut down. action-writer.ts:25-30 refuses an existing file. Journals are now per attempt, with latest.json, retention of eight, and a step 0 check that the path is free.

3. Accepted: the restored marker was not tied to an attempt. Restore is now an action inside each attempt's journal.

4. Accepted: restore could fail the launch. startReplacementService throws unless the service is stopped and unchanged (replacement.ts:92-98). Restore now runs after the daemon start command (startup/daemon.ts:97-98), skips a running or changed connector, never fails the start, and is marked not needed after a boot change, using readHostBootIdentity (boot.ts:9).

5. Accepted: a turn started after the review was stopped without the question. controls.ts:214-222 sends once the review callback passes, and the runtime fingerprint digests runtime state, not session status (inspection.ts:21-39). Consent is now the exact set of ids shown, checked at dispatch.

6. Partly accepted. The timer is removed: the fence is attempt-bound and drains in-flight launches before the final live() check. The helper's offline inventory is not added. Owners are launched only by the daemon, which holds the fence until it exits once services-stopping has been received. The only remaining gap is the engine's channel dropping after that point while the helper still runs. Then any newly launched owner is detached exactly as in every ordinary daemon stop today (daemon.ts:1113-1117) and is adopted at the next start, so it is not lost.

7. Accepted: host-stopping was sent too early and never withdrawn. It is now sent only on services-stopping, withdrawn by host-stopping-cancelled, and windows confirm once through /frontend/status before suspending.

8. Accepted and made moot: an abandoned attempt would resume later. Boot resume is removed entirely (see 11).

9. Accepted: step 0 was stricter than startup. guard.ts:51-58 refuses any non-terminal operation, while startup/daemon.ts:58-64 refuses only dispatched unfinished ones or live workers. Both the helper and the dialog's instant refusal use startup's criterion, and a held coordinator claim answers busy.

10. Accepted: agents inside terminals. detected_agent_type is a hint (sessions.ts:104), so the agent is not restored on resume. These terminals are named in Working now with their cost, and the resumability guarantee is narrowed.

11. Accepted: boot resume would undo the shut down at an unattended reboot. The default is true (config.ts:34-35) and linger starts puddled at boot (install.sh:618-619). Boot resume, its columns and migration 057 are removed. No migration is needed at all, because the attempt lives in daemon memory and the durable intent is the existing runtime_stop_requests.

12. Partly accepted. The switch, stop_working, the 'working' reason and --keep-working are dropped, and Working now is the one question with Shut down as yes. Rejected: the claim that the fingerprint recheck catches a turn started after review. It does not (inspection.ts:21-39), so the consent check of 5 is kept.

13. Accepted: stopped windows never came back. ws.ts:557-577 is the only reconnect path. Start now probes first and resumes without a refresh when the daemon is up, and a visible stopped window probes at most once per 30 s. The paused client resumes only on cancellation or the probe.

14. Accepted: nohup and none hosts. inspection.ts:22-24 throws there. The entries are hidden on those hosts until P4.

15. Accepted: the login option. It is reworded per supervisor (boot on systemd because of linger, login on launchd), moved out of the build unless he asks for it, and the re-enable journal is left until he answers.

16. Accepted: the puddle stop command. It is removed. The engine stays in cli/src/lib so a verb can be added later.

## 5. Open questions

The defaults are what gets built if he does not answer.

1. After a shut down, should his stopped sessions come back by themselves at the next explicit launch (puddle launch, the desktop app or Start Puddle, never at boot or login), or stay stopped until he resumes each one? Default built: they stay stopped and resumable from the sidebar, and the dialog says so.

2. On hosts installed with nohup or no supervisor, should the action be hidden until the daemon can be stopped and started there, or offered as "Stop all sessions" with no claim about the daemon? Default built: hidden until P4.

3. Does he want an option to stop Puddle starting automatically at boot (Linux) or login (macOS), and if so should the next explicit launch turn it back on? Default built: no option. Package 2 is built only if he asks.

## 6. Reuse

Session stopping:

- RuntimeControls.stop with its review callback, durable stop intent and single send (packages/daemon/src/runtime/controller/controls.ts:205-245, packages/daemon/src/db/stores/runtimes.ts:182-200). Its authorised argument is the caller's closure (controls.ts:75-77), so the attempt passes its own.
- HuddleControls.stop (packages/daemon/src/runtime/huddle/controller/controls.ts:386-417).
- inspectSessionRemoval, removalRuntimeInventory and their blockers (packages/daemon/src/host/removal/runtimes/inspection.ts:21-97), and inspectHuddleRemoval (packages/daemon/src/host/removal/runtimes/huddle.ts).
- The structure of HostRuntimeRemoval.review (packages/daemon/src/host/removal/runtimes.ts:43-89).
- The killed event as SessionService.kill records it (packages/daemon/src/sessions/service.ts:1382-1386).
- Session status and detected_agent_type (packages/shared/src/api/agents/sessions.ts:65-72, 104), and the clean-exit transition (packages/daemon/src/runtime/controller/reconcile.ts:559-566).
- SessionService.resume for the owner's manual resume (service.ts:989-1021), unchanged.

Supervision:

- stopServiceForReplacement, prepareServiceReplacement and startReplacementService (packages/daemon/src/host/supervision/replacement.ts:66-118).
- serviceIsStopped (packages/daemon/src/host/supervision/stopped.ts:80-101).
- inspectRunningService and inspectHostServiceManager (packages/daemon/src/host/supervision/inspection.ts).
- readSupervisorMarker (used at packages/daemon/src/host/startup/daemon.ts:68).
- inspectConnectorManager and its sequence (packages/daemon/src/updates/preflight/connector.ts:30, 129-141).
- readHostBootIdentity (packages/shared/src/node/installation/boot.ts:9).

Exclusion, journal and helper:

- acquireHostClaim, acquireInstallationLock, requireNoHostRemoval, and startSelectedDaemon's ledger and worker check (startup/daemon.ts:44-65).
- HostActionWriter (packages/daemon/src/host/installation/action-writer.ts), one file per attempt because its constructor refuses an existing journal (action-writer.ts:25-30).
- The helper entry and argument gate (packages/daemon/src/host/installation/entry.ts:17-118) and the CLI invocation pattern of start.ts (packages/cli/src/lib/installation/host/start.ts:16-37).

Frontend and transport:

- The /frontend/updates gateway wiring for origin, authority and one-mutation limits (packages/cli/src/lib/serve/host-updates.ts, ui-server.ts:137-153), with its abort applying only until acceptance.
- HostConnection, opened by the engine for the attempt rather than per request.
- The host-update admission shape (control.ts:106-118).
- AttachedDaemon.stop (packages/cli/src/lib/connection/attached-daemon.ts:51-84).
- refreshController for Start when the daemon is really down (packages/web/src/lib/transport/frontend-refresh.ts).
- browserTransport() gating (RevealInFileManagerItem.tsx:10-19), useAllSessions (queries.ts:149-157), Dialog, Disclosure and recipes, and the RuntimeDialog query pattern.
- The WS profile filter's default deny (profile-access.ts:98-100).

DELIBERATELY NOT - HostRuntimeRemoval.apply. It throws on any blocker or inventory change before stopping anything, records no killed events and has no per-owner outcomes (runtimes.ts:92-146).
- HostRemovalGuard.requireHeld as the update criterion. It refuses on any non-terminal operation, including undispatched history (guard.ts:50-58), which is stricter than startup and would refuse after the dialog showed ready.
- The removal record, result.json, unregister steps, --disable-all and connector disable (packages/daemon/src/host/removal/coordinator.ts:57-173, packages/connector/src/admin.ts:96-100).
- withRemovalRuntimes (packages/daemon/src/host/removal/controller.ts:17-81). Owners are stopped while the live daemon still controls them.
- daemonUpdatePause (packages/daemon/src/updates/maintenance/daemon.ts). It pauses controls, which would block RuntimeControls.stop.
- SessionService.beginShutdown. It is one-way. The attempt-bound fence is reversible.
- installConnectorSupervisor (packages/connector/src/supervisor.ts:18-53). It rewrites and enables the unit.
- The channel's participating() for the post-acceptance loop (control.ts:77). It turns false when the requesting socket closes.
- The boot auto-resume loop (packages/daemon/src/daemon.ts:842-849). Not extended: shut down sessions are not resumed automatically.

## Deviations

- 2026-12-08, P1a: the protocol is application 28.67, not 28.66. 28.66 was taken by account usage (responsiveness L2) before P1a was built. Every "28.66" in this plan means 28.67. `HOST_SHUTDOWN_FEATURE` in `host-shutdown.ts` holds it.
- 2026-12-08, P1a: P1a added a few small shapes the plan implies but does not name, so later parts add none: `frontendShutdownQuerySchema` (`?attempt=`), `frontendShutdownAcceptedSchema` (the 202 body), `frontendStatusQuerySchema` (`?probe=1`) and `HostControlClient.hostShutdown`, which the P1c engine calls. `hostShutdownServicesResultSchema` is a first draft of the helper's private output: P1b may change it, since it never crosses a released boundary.
- 2026-12-08, P1a: the daemon keeps the ids of its last 16 reviews in memory. `stop-sessions` with any other review id, for example one from before a daemon restart, is answered `changed`.
- 2026-12-08, P1a: a refused review (`shutdown_in_progress`) carries a fresh review id that is never accepted, an empty fingerprint, no owners and zero counts.
- 2026-12-08, P1a: the review cannot report the connector as `stopped`: from the daemon, a stopped connector and an absent one both leave no answering socket, and the review never asks a service manager. It reports `absent`, `running` or `unknown`.
- 2026-12-08, P1a: the review never produces the blocker `huddle_cleanup`. It appears as an owner's reason when a huddle's stop is recorded but its exit, including its agents' cleanup, is not confirmed.
- 2026-12-08, P1a: `services-stopping` is accepted only on the channel that sent `stop-sessions`, so a later channel cannot announce or hold a fence its engine no longer owns. `abandon` is accepted from any host-wide channel, which "Cancel the earlier shut down" needs. Abandon sends `host-stopping-cancelled` even when `host-stopping` was never sent.
- 2026-12-08, P1a: an abandon that arrives after every session stopped leaves the phase `sessions_stopped`, with the fence lifted. An abandon mid-loop leaves the owners not yet reached `planned`, and the phase `incomplete`.
- 2026-12-08, P1a review: the plan contradicted itself on the fence after `services-stopping` (2.4 step 1 said it holds, step 3 and review note 6 said the engine channel closing ends it). Holding it left a daemon whose engine died, or whose abandon reply was lost, refusing every launch until it restarted. The engine channel closing now lifts the fence at any point, and after `services-stopping` it also sends `host-stopping-cancelled`, unless the daemon itself is closing. `host-stopping-cancelled` is sent at most once per attempt. Review note 6's gap is unchanged: a launch after that point is detached and adopted at the next start.
- 2026-12-08, P1a review: a huddle's Stop can stop the agents it spawned through its cleanup, which checks no consent. The huddle's review callback now refuses `unconsented_work` when a live agent it spawned (`huddle_runtime_spawns`) is working and was not consented. It does not read each execution's cleanup policy, so a `retain-owned` huddle is refused too. That costs nothing extra: the same agent would be refused on its own turn.
- 2026-12-08, P1a review: an owner found exited before its turn is `stopped` only when a stop request was recorded for it (step 4a), otherwise `not_stopped` with reason `changed`. No `killed` event is recorded for an agent stopped by a huddle's cleanup, as for an ordinary huddle Stop: a concurrent user stop records its own, and a second would duplicate it.
- 2026-12-08, P1a review: `pause()` and `resume()` on `HostControlClient` (section 3, P1 Shared) are built in P1c with the engine that calls them. P1a added only `hostShutdown()`.
- 2026-12-08, P1a review: the attempt is now also tested against the real `RuntimeControls` queue and runtime store. `HuddleControls.stop` is still exercised only through its own tests (consumption before the one send), not composed with the attempt.
- 2026-12-08, P1a: an accepted `stop-sessions`, `services-stopping` or `abandon` keeps its reply when the channel's lease lapses after acceptance, because the attempt already exists. Without this the host-update rule would answer `rejected` for an attempt that is running.
- 2026-12-08, P1a: the test that older browsers drop the new WS types uses an unknown type rather than the two new ones, because P1d will handle those two in this browser.
- 2026-12-08, P1b: retention keeps the eight newest journals, in the order `latest.json` records, and deletes every older one, whatever its `restore-connector` state. The plan kept older journals whose restore was still planned, but only the latest attempt's restore is ever read, and a restore that never runs (for example after a boot started the daemon directly) would have kept them forever. Ordering by `latest.json` rather than file times keeps it exact when attempts follow within a millisecond.
- 2026-12-08, P1b: `HostActionWriter` gained a fourth state, `skipped`, and a `skip()` that records a planned action as unnecessary without dispatching it. The restore uses it for "not needed", and for a daemon stop that was never sent once startup has proved the daemon stopped. Update and removal journals never produce it.
- 2026-12-08, P1b: the helper refuses with a new `service_unknown` when the daemon's service, matched to the PID in `runtime.json`, or an installed connector cannot be identified exactly. Nothing is stopped then. An installed connector that is already stopped is left alone and gets no restore.
- 2026-12-08, P1b: the connector counts as stopped only when its service is stopped and its private socket no longer answers. If the connector is not proven stopped, the daemon stop is not sent, so the daemon stays visible.
- 2026-12-08, P1b: an unknown kernel boot identity, at the shut down or at the next start, skips the restore as if the boot had changed. Starting a connector when a reboot cannot be ruled out is not proven safe.
- 2026-12-08, P1b: `--start-daemon` now prints its restore result as one JSON line, `{connector_restore}`. The CLI ignored its output before and still does until P1c reads it.
- 2026-12-08, P1b review: a connector that shut down stopped is restored before the helper returns when the daemon stop was never sent (the connector stop confirmed late, or the daemon stop refused before dispatch), because no explicit start follows while the daemon runs. A daemon stop that was sent but not confirmed keeps the restore for the next explicit start, since the daemon may still be exiting. A helper that is interrupted sends nothing more, so its restore stays planned. The next shut down that finds the connector stopped carries the latest attempt's unrestored connector, in the same boot, into its own journal. While the daemon keeps running and no shut down follows, nothing restores it: P1c should offer the restore when it observes such an attempt.
- 2026-12-08, P1b review: `HostActionWriter` gained `withdraw()`, which records a started action as `skipped` when its own checks refused it before the one command. Observation then reports the service as running rather than a stop sent but unconfirmed. A crash between marking the action started and those checks still leaves it `started`.
- 2026-12-08, P1b review: an unreadable `latest.json` or attempt journal, or a missing journal for the attempt `latest.json` names, is read as nothing to restore (`none`), not `failed`. `failed` now means a restore was attempted. The next shut down rewrites `latest.json`.
- 2026-12-08, P1c: `POST /frontend/shutdown` also takes `{abandon: attempt_id}`, as `frontendShutdownPostSchema` and `frontendShutdownAbandonSchema`, inside 28.67 with no second bump. The plan named the abandon action but no body for it.
- 2026-12-08, P1c: the daemon now refuses `abandon` from another channel once `services-stopping` was accepted, while the attempt's own channel is open. P1a accepted it from any host-wide channel. The plan says Cancel applies only before the services step has begun, and a second window's abandon could otherwise lift the fence while the helper is stopping the daemon. The engine answers its own route 409 `shutdown_services_started` in the same case.
- 2026-12-08, P1c: a preflight refusal answers 409 `shutdown_refused`, not 202. Nothing was accepted by the daemon, and 202 means acceptance. The refusal's reason is stored and readable at `GET ?attempt=<id>`.
- 2026-12-08, P1c: the review GET also runs the helper's read-only `--inspect-shutdown` with a throwaway attempt id, so an update, a removal or a held installer shows as refused, and a stopped connector shows, before the owner confirms.
- 2026-12-08, P1c: on an SSH-attached host the helper still runs its preflight. Its `unsupported_supervision` answer is accepted there, because it comes only after the update and removal checks passed.
- 2026-12-08, P1c: the Vite development gateway does not offer the route. A development daemon is not the installed service, and its stop would not be the reviewed one.
- 2026-12-08, P1c: the status poll runs once a second for 300 reads, then every 30 s, to stay within one channel's 1024 request budget. The engine's own `HostConnection` keeps reconnecting once a second while the helper runs and the daemon is gone, bounded by the attempt.
- 2026-12-08, P1c: the restore the P1b review asked P1c to offer is not a separate action. The progress lists a connector the helper stopped beside the daemon's reason. No helper verb was added. (Corrected by the P1c review, below: the next explicit start restores it only if one follows.)
- 2026-12-08, P1c: `--start-daemon`'s `{connector_restore}` is surfaced as a launch log line (`restored` as info, `failed` as a warning), not a browser notice. (Extended by the P1c review, below.)
- 2026-12-08, P1c: the attached stop does not stop a connector, since an SSH-attached host has no supervised one.
- 2026-12-08, P1c: `/frontend/status` now refuses unknown query parameters with 400, as its strict query schema says.
- 2026-12-08, P1c: in an incomplete attempt, owners still `planned` or `started` are listed as not stopped with the reason `changed`, since the progress has no reason for an owner never reached.
- 2026-12-08, P1c: no end-to-end test was added. The isolated harness runs a real `puddled` under a `nohup` marker, where the route is `unsupported`.
- 2026-12-08, P1c review: when the daemon stop was sent but not confirmed, or the helper was interrupted, and the daemon in fact keeps running, no explicit start follows, so nothing restores the connector the attempt stopped. Remote access stays off until a later shut down and start carries the restore, or the host restarts. The progress now says so with `connector_restore: 'pending'`, inside 28.67 with no second bump, and P1d names it. No helper verb was added: a restore beside a daemon whose stop may still be completing could start the connector while the daemon exits, and the plan's single restore point is the next explicit start.
- 2026-12-08, P1c review: the start's `{connector_restore}` also reaches the browser. The frontend a start launched reports `restored` or `failed` as `connector_restore` on `/frontend/status` (28.67, no second bump) until its next accepted shut down, so P1d can show it in the Start result. `puddle install daemon`'s start now logs it too.
- 2026-12-08, P1c review: the engine is tied to the frontend's own host connection, as `/frontend/updates` is. Every review, abandon and attempt requires it ready with the generation it had when the request began, and its change closes the attempt's channel until acceptance.
- 2026-12-08, P1c review: a `services-stopping` reply whose channel is lost with it ends the attempt without the helper, because the daemon then lifted its fence and withdrew `host-stopping`.
- 2026-12-08, P1c review: `--stop-services` is given six minutes, sized from the helper's own 15 s commands and 15 s proofs. After a lost reply the journal is read up to six times, 10 s apart, until it has settled, so a helper still running on an SSH host is not reported as having left the daemon running. Each read is an observation and nothing is resent.
- 2026-12-08, P1c review: an abandon the daemon rejects is `shutdown_services_started` only for an attempt this frontend saw reach its services step, otherwise `shutdown_changed`. The daemon cannot tell the two apart for an attempt of another frontend, so a second window's Cancel after the services step began reads as changed.
- 2026-12-08, P1c review: the supervisor marker is read when the host connection becomes ready, once per generation, and a failed read is not kept.
- 2026-12-08, P1c review: on SSH, while the host is stopped on request or the attached daemon is suspended, a reconnected tunnel is ready on its local listener alone. It never probes or restarts the stopped daemon, so a dropped link reconnects once and then only the tunnel's existing local listener check runs. While the SSH link itself stays down the tunnel still retries it, as it does for any frontend. A readiness probe that throws now counts as not ready, which also stops a failed restart of an attached daemon from ending the frontend.
- 2026-12-08, P1d: `FrontendStatus`, the type inferred from `frontendStatusSchema`, is now exported from `connection-auth.ts`. It is a type only, so the wire is unchanged and there is no protocol bump.
- 2026-12-08, P1d: the host identity menu item reads "Shut down Puddle…", as the palette does, rather than a bare "Shut down", so the menu names what stops. The Settings button keeps "Shut down…" under its "Shut down Puddle" row.
- 2026-12-08, P1d: opening Shut down from Settings leaves the Settings dialog open beneath it. Closing Shut down returns to Settings → Host where the owner was.
- 2026-12-08, P1d: the also-stops block reserves three lines and the afterwards block one invisible line until the review arrives, so the dialog does not grow when the daemon work line wraps. Without it the dialog jumped 20 px in the browser check.
- 2026-12-08, P1d: working sessions of every profile are listed under Working now, not under the other profiles' disclosure, because consent must name every session whose turn is lost. Sessions of a profile the window has not cached are grouped under "Other profiles".
- 2026-12-08, P1d: a refusal the daemon gives at confirm (409 `shutdown_refused`) is read back from the attempt's progress, as P1c stores it. Any other 409 reads the review again in place, and `shutdown_changed` says the list changed. A failed progress read says what stopped is unknown and to reconnect to see it, and a 404 says the shut down did not start and nothing was stopped. Both offer only Close, and nothing is resent.
- 2026-12-08, P1d: `daemon_stop: 'unsupported'` on a frontend that offered the entry when it was read is shown as the `unsupported_supervision` refusal, not hidden while the dialog is open.
- 2026-12-08, P1d: after a Start's reload, `connector_restore` is shown as a notice: `failed` once per frontend instance in each tab, `restored` only in the tab whose Start launched it. The plan left its form open.
- 2026-12-08, P1d: the strip waits while the Shut down dialog is open over a stopped host, so Stopped and the strip are never shown together.
- 2026-12-08, P1d: a window that receives `host-stopping` from another window's attempt and then drops may show the strip before its own dialog, if it has one open on a different attempt, reaches a final state. Not exercised.
- 2026-12-08, P1d: the UI preview gained Shut down fixtures (`dev/preview/shutdown.ts`) chosen by a `sessionStorage` scenario, and counts every preview request on `window.__previewRequests` so the browser check can prove a stopped window makes none. In the default preview the entries are shown, since the preview reports a systemd frontend, and a shut down there stops nothing and reaches Stopped at once.
- 2026-12-08, P1d: the browser check opens the palette by clicking the header's command field rather than ⌘K, which headless Chromium on Linux does not send as `meta+KeyK`.
- 2026-12-08, P1d review: a window that shows Puddle stopped no longer offers Shut down from any entry (2.2 named only remote, mobile, the feature floor, the capability and nohup or none hosts). A review there could only wait for a daemon that is not running. Start Puddle is the offered action.
- 2026-12-08, P1d review: while the strip shows, changes made from the page fail at once instead of pausing, and any that paused anyway are dropped at Start with one notice. 2.7 said nothing polls in a stopped window but did not say what a write does there.
- 2026-12-08, P4: the daemon's exit is the host-shutdown command `exit-daemon` inside 28.67, not a new top-level control message. The `windows-native` branch has a top-level `{t:'shutdown'}` (its 28.41) with an `onShutdown` option. Reusing the attempt keeps the exit on the attempt's own channel, after `services-stopping`, behind the fence and once. When the two branches meet, one of them must be mapped onto the other, and a Windows host must not gain a second way to stop its daemon.
- 2026-12-08, P4: a connector on a `nohup` host was started outside Puddle, through `puddle remote enable --foreground` and `puddle remote run` under the user's own supervisor, since Puddle installs no connector service without systemd or launchd. Shut down reports it from its socket and leaves it running, with no stop and no restore planned. The dialog says so and shows no Remote access step.
- 2026-12-08, P4: the shut down journal's `daemon` may now be null, with the reviewed pid as `detached_pid` and `connector` null. A journal is refused unless those go together. `HostActionWriter` gained `begin()`, which marks the next planned action started without dispatching it, since the dispatch is the engine's own `exit-daemon`. Update and removal journals never use it.
- 2026-12-08, P4: the services step on a `nohup` host is two helper calls with the engine's exit between them. A lost first reply sends no exit, since the intent may not be recorded. A refused exit ends the attempt as `changed` and leaves `stop-daemon` started in the journal, since nothing proves the daemon will not exit later. A lost exit reply is still followed by the proof, which sends nothing.
- 2026-12-08, P4: a `nohup` home is refused as `service_unknown` unless `puddled.pid` and `runtime.json` name the same pid and the controller claim is still held. The daemon repeats the pid check when the exit arrives. Neither record is ever signalled.
- 2026-12-08, P4: before P4, Start Puddle on a `nohup` host failed: the frontend found a persistent installation, `--start-daemon` threw in the service inspection, and observation timed out. `--start-daemon` now reads the marker first and starts the daemon detached as `install.sh` does.
- 2026-12-08, P4: the legacy daemon (`runtime: false`) has no launch fence, so its `services-stopping` is always refused and Shut down never reaches its services step there. Production always runs independent runtimes. The end-to-end fixture daemon therefore runs with independent runtimes, and no runtime installed, for the P4 file only (`PUDDLE_E2E_INDEPENDENT=1`). This also answers P1c's note that no end-to-end test was possible: one now runs under a `nohup` marker.
- 2026-12-08, P4: a `none` marker stays hidden. Nothing records how such a daemon was started, so nothing could start it again after a shut down.
- 2026-12-08, P4 review: the detached start keeps the update and installer exclusion until the new daemon has recorded its port with the controller claim held, at most 60 s, and only then writes `puddled.pid`. It first refuses when both install records name a process that still exists, read from `/proc` on Linux and counted as existing elsewhere. The plan's "the recorded pid is not this installation's live daemon" is checked that way, without a signal. The claim is probed only after the port is recorded, so the probe never takes it from a daemon still starting.
- 2026-12-08, P4 review: the helper gained a third shut down verb, `--withdraw-exit --attempt <id>`, which the plan's P1b list does not name. The engine runs it once when it knows it never sent the exit the helper recorded as started: the first reply was lost, or the daemon refused `exit-daemon`. It marks `stop-daemon` skipped only while the controller claim is held, and sends nothing. This supersedes the earlier P4 note that a refused exit leaves `stop-daemon` started: a daemon that exits later for another reason is still seen as stopped by its free claim. The intent is still recorded before the one send, and the progress names the daemon as left running (`changed`) rather than a stop sent but not confirmed. No wire shape changed.
- 2026-12-08, P4 review: the Settings entry and the dialog's description name remote access only on a `service` host. An SSH-attached stop does not touch the connector either, so `attached` gets the shorter line too.
- 2026-12-08, P4 review: item (7)'s session half and its Start through the refresh route are not built. A session needs an installed runtime release in the test home, and both the replacement frontend and the session owners would be processes the harness could stop only by a recorded pid. The start goes through `ensureDaemon`, which the replacement frontend's launch runs, and the e2e fixture daemon gained a stop file so a detached daemon left by a failure is stopped without a signal. Packaging a runtime archive into the isolated harness, with owners the harness can stop by handle, is what is left. Neither belongs to a later part of this plan.
- 2026-12-08, P5a: section 2.9 is corrected as built. The protocol is application 28.74. The daemon's review enum gains no `windows` value: CLIs from 28.67 parse that reply strictly and the daemon cannot learn its peer's version, so it still reports a Windows home's supervisor as `unknown`. The private helper result gains `windows_task` and `windows_detached` instead, and the CLI will copy them into the frontend-only `windows_start`. The supervisor exits too, through its own `shutdown`, recorded as the action `stop-supervisor`. The connector has no restore and no connector journal entry on Windows: the supervisor starts it again from its marker when it starts. The supervisor contract does not change, and `stop-runtime` is still never used.
- 2026-12-08, P5a: the helper result has no `kept` connector value. A connector another process serves is reported `running`, with no `stop-connector` planned and `connector_supervised: false` in the journal. `--inspect-shutdown` on Windows lists the actions a stop would plan, all `planned` with no journal, so the CLI can tell a kept connector from a supervised one. On POSIX inspection still lists none.
- 2026-12-08, P5a: observation of a recorded Windows attempt writes nothing, even when it now proves a started action. A reopened journal is only observed and never sent again.
- 2026-12-08, P5a: the daemon has its own proven host pipe probe (`host/shutdown/windows/pipes.ts`), the same reading as the CLI installer's `probeHostPipe`. Moving that probe into the shared package would have changed CLI imports outside P5a.
- 2026-12-08, P5a: on Windows any update worker record refuses Shut down with `update_in_progress`, as Windows startup refuses it, because no update worker can run there and a record of one is never taken as ended.
- 2026-12-08, P5a: Puddle creates no job object around an owner or its agent. `conpty-helper.cs` only reads whether its own job kills on close (lines 88 and 922). The reap at a runtime's retirement ends only processes still attached to the session's console (`pty/conpty-teardown.ts` lines 3 to 22 and the `consoleTargets` selection, `pty/console-reap.ts` lines 24 to 33). A program an agent started in the background that left the console, such as a GUI program or a process in its own or no console, keeps running after Shut down, so the dialog's line saying so stays. A Node-based agent's own runtime may still end its non-detached children through a job of its own, which is that agent's behaviour, not Puddle's.
- 2026-12-08, P5a review: a `stop-supervisor` refused by its own check before its send goes back to `planned`, not `skipped`, because the helper result has no supervisor field. Any state but `finished` means the supervisor is not proven gone, and P5b maps that to incomplete with the daemon stopped.
- 2026-12-08, P5a review: the plan's "no restore on Windows" holds only when the supervisor exits. If it stays resident after a finished `stop-connector`, Start Puddle sends only `start-daemon`, so remote access stays off until the supervisor next starts. Nothing writes the connector's marker yet, so this cannot happen today. P5c's incomplete wording says remote access stays off until the supervisor next starts when the result shows `stop-connector` finished and `stop-supervisor` not. A journalled `start-connector` on the Windows start path belongs to the package that first writes the connector's marker.
- 2026-12-08, P5b: the build notes ask for `stop-supervisor` in `not_stopped`, but the progress items are `session`, `connector` and `daemon` only. A `supervisor` value would be a wire change and would break the web's types, which is P5c's work. A supervisor that did not exit is reported as `incomplete` with the daemon in `stopped` and nothing more in `not_stopped`. Only a Windows stop can produce that, so P5c can read it from there, or add the value with its own minor.
- 2026-12-08, P5b: the engine now takes the daemon in `stopped`, not the `stopped` phase, as its proof. On other hosts the two always agree. On Windows a supervisor that did not exit leaves the daemon stopped, so no `abandon` is sent and the frontend counts the daemon as stopped.
- 2026-12-08, P5b: the review cannot tell a connector the supervisor parents from one another process serves: the helper reports both `running`. The engine shows the Remote access step only when the helper planned `stop-connector`. P5c's description ("and remote access" only with that step) needs that fact in the review, which is not on the wire yet.
- 2026-12-08, P5b: SSH to a Windows host is refused by the platform in the daemon's `GET /api/host`, read through the tunnel before the marker, once the tunnel exists. A failed read keeps the marker read and is asked again, so other SSH hosts behave as before.
- 2026-12-08, P5b: a review whose helper cannot be read turns a Windows `daemon_stop` into `unsupported`, because only the helper says what starts Puddle again. Other hosts keep their unrefined review, as before.
- 2026-12-08, P5c: section 2.9 now describes what was built, dated, and lists its five decisions as overrulable.
- 2026-12-08, P5c: the CLI review shows a running connector the Windows supervisor will not stop (no `stop-connector` planned) as `unknown`, not `running`, so the dialog never lists it under what stops and its description names remote access only when the step exists. No wire shape changed: `unknown` was already a value. This answers the P5b note that the fact was not on the wire.
- 2026-12-08, P5c: an incomplete Windows result with the daemon stopped offers Start Puddle instead of "Shut down again", since a review there could only wait for a daemon that is not running, and the window shows the stopped strip after Close. When `stop-connector` finished, the result adds "Remote access stays off until Puddle's background supervisor next starts."
- 2026-12-08, P5c: the afterwards block reserves the longest line for its own host kind (the systemd line elsewhere, the Windows sign-in line on Windows), so the Windows dialog keeps its final height while the review arrives. The Windows dialog is 700 px tall against 658 px for the others.
- 2026-12-08, P5c: the web offers `windows` only from 28.74, as the CLI already did, so an older daemon answered by a newer frontend never shows the entry.
- 2026-12-08, P5c review: P5c offered Start Puddle after a supervisor that did not exit, and a failed Start said "Run puddle refresh in a terminal". While that supervisor still answers with `stopping`, `startSelectedWindowsDaemon` refuses the start ("not positively stopped"), and `puddle refresh` reaches the same refusal, so the advice could not help. The stopped state now remembers the supervisor left behind, and a failed Start in the dialog and the strip says to wait and choose Start Puddle again, or sign out of Windows and back in.
- 2026-12-08, P5c review: a supervisor that has closed its pipe but not exited (it is in `owners.close()`, waiting on an owner start or stop in flight) does not block Start: the pipe is absent, so Start starts a new supervisor beside it. This is a decision the owner can overrule. The old one has already stopped its daemon and connector before closing its pipe, and its owner supervisor refuses any new start once closing, so the two never run two daemons. Refusing the start on a live old supervisor in the process table would add a hidden PowerShell `Win32_Process` read to every Windows start and would make Start a dead end until sign-out if that supervisor never exits. Nothing kills the old supervisor.
- 2026-12-08, P5c: the supervisor-left line is not a progress value. The web reads it from `incomplete` with the daemon in `stopped` on a Windows attempt, as the P5b note proposed, and no `supervisor` item was added to the wire.
- 2026-12-08, P5d: the supervisor-left fact is now on the wire after all (application 28.75, `supervisor_left` on `/frontend/status`). Read from progress only, it reached only the window whose open dialog followed the attempt, so another window, a reload or a dialog closed during Stopping showed a plain "Puddle is stopped.".
- 2026-12-08, P5d: the P5c review's "choose Start Puddle again" could never work. The refresh behind Start ends the window's own frontend before its launch, so after a failed Start nothing serves the window. The line now says to wait and open Puddle again, or sign out of Windows and back in first, then open Puddle.
- 2026-12-08, P5d: section 2.9's "nothing of Puddle stays running" and the P5c `unknown` connector were both short of the truth. A connector another process serves keeps running, and the frontend review now says so with `connector_kept` (28.75), the same wording as on a nohup host. The P5c note above that showed it `unknown` is superseded.
- 2026-12-08, P5d: the P5b SSH note above ("A failed read keeps the marker read") no longer holds. Since `21c6c178` a failed platform read answers `unsupported` with no marker read and is not kept, so the next read asks again. No `cat` can then reach a host that may be Windows.
