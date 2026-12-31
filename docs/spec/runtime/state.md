# Provider lifecycle, terminal replay and durable bindings

[Back to SPEC](../../../SPEC.md)

Provider release numbers recorded in this specification and in adapter comments
identify tested builds. Check the required capability directly wherever possible.
A version restriction requires evidence of the exact incompatibility, the narrowest
affected range, and a reason a safe capability check is insufficient.

The runtime agent state reports sidecar roots and hidden ports, and retains
interactive fallback when optional integrations are unavailable. Foreground-mode probes and
Codex sidecars use the launch environment, including its executable search path,
rather than relying on the service manager environment. Codex lifecycle cleanup
waits for app-server exit and escalates to SIGKILL after 1.5 seconds if needed.
If its bridge cannot start, Codex interactive fallback checks help for `--no-daemon`
and remains marked as degraded synchronisation. It must not attach to the shared
Codex daemon, whose idle conversation retention can outlive the PTY and block an
immediate restart. Existing shared-daemon conversations may still need their
native inactivity grace period before a replacement can acquire them. Managed Codex bridges request zero idle thread-unload delay in both TUI and app-server configuration; busy native work is never forcibly unloaded.
OpenCode 2 interactive and headless launches similarly use `--standalone` to
keep their server inside the runtime lifetime, including degraded interactive
launches. OpenCode with the required router, session and event APIs uses a separate managed TUI plugin: the selected router state binds native identity, while durable inbox delivery, assistant-step and execution events correlate exact replies. Read watermarks and unrelated server activity never select a conversation. A managed blank/home route creates one native session before the first prompt, with navigation and cleanup fenced against late replies. The stable loader selects each owner's pinned helpers; older owners without V2 assets remain inert. Missing APIs leave synchronisation in fallback. OpenCode 1 retains its existing private-server startup arguments;
Claude Code and Gemini use their foreground CLI and hook-based integrations. Claude's native background copies carry `CLAUDE_JOB_DIR` and inherit the foreground hook nonce. Unattached copies' hooks remain inert. For Claude supervisor protocol 1, a newly discovered background fork of a managed live source attaches in a separate Puddle terminal; the original remains active. Catalogue metadata only proposes attachment: the normal admitted launcher verifies the account, exact job, native conversation, working directory and worker processes. Persist one attachment intent and never retry an uncertain launch automatically. Archived, historical, foreign-account and unrelated copies are not auto-attached.

The Claude viewer binds one native job through a private bounded terminal bridge; leaving that view cannot open Claude's agent picker and silently select another job. Detachment and owner recovery preserve the worker, while explicit session stop issues one verified native stop and checks worker exit. An unavailable or unsupported supervisor never permits duplicate foreground/headless execution. The supervisor's launch conversation ID remains distinct from the current conversation after `/clear`; native hook routing and fresh CLI observations resolve the latter. Per-job private routes select each owner's pinned helpers and nonce, preserving foreground V1 dispatch compatibility. Reattachment does not submit an interruption prompt or replay input. Because a native composer may retain a draft, automated input remains unavailable until a native turn establishes a clean boundary. Runtime 1.1 advertises this launch capability; the daemon checks the exact pinned runtime before dispatching a live-job resume. Major-1 adoption and existing IPC/retained-state shapes remain compatible, and ordinary launches do not require the feature. This integration does not imply installed-profile, paid-provider or cross-version acceptance.
If a foreground-mode probe is inconclusive, the adapter refuses launch;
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
