# Artifacts panel and scheduled chats

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

Status: design, 2026-12-14, nothing built. This is phase 4 of the continuity work. Phase 3 is `docs/roadmap/memory-and-history.md`. Both phases are built later, after other work, in an order not yet settled. A0 lands this design with an empty `docs/acceptance/artifacts-and-schedules.md` before any code.

Branch: `integration`, which joins `chat-mode` and `windows-native` (`docs/acceptance/integration.md`). An earlier plan put A0 to A16 on `chat-mode` and A17 to A22 (the Windows huddle owner) on `windows-native`. Both lines now meet on `integration`, so scheduled chats work on Windows once A17 to A22 have landed there. The baseline is application protocol 28.86 (`packages/shared/src/protocol.ts:456`, `PROTOCOL_VERSION`), runtime protocol 1.3 (`packages/shared/src/runtime/protocol.ts:18`, `RUNTIME_PROTOCOL_VERSION`) and migration 058 (`packages/daemon/src/db/migrations/058-auto-continue-redecisions.ts`). The protocol minors, runtime capabilities and migrations this design plans carry no number here. Each takes the next free one when its package lands.

Every `path:line` was read on 2026-12-14 in the `integration` worktree at `aab1128e`. The design was first written against `a9812076` and then rebased onto `aab1128e`, which adds packages K20 to K25 (`docs/acceptance/integration.md`). Symbol names are given beside line numbers. Paths are under `packages/` unless they start with `docs/`, `scripts/` or a top-level file name. "Known" means read in code. "Docs" means stated in documentation and not run. "Inferred" means reasoned and not run. "Not checked" means nobody looked. "Planned" means stated in the phase 3 design and not built.

## 1. Goal

Two features for chat projects, both built from parts Puddle already has.

The **artifacts panel** shows what a project has published. Chat projects keep `artifacts/INDEX.md`, a table Claude maintains with a title, a local file, a link and the publishing account for each artifact. The panel reads that file and lists each artifact with its current link. It offers **republish**: a new chat on a chosen account publishes the local file again as a new artifact and adds the new link to the index. When the chosen account is the one that published, the same action becomes **update in place** and keeps the link. Puddle never publishes, reads or updates an artifact itself.

**Scheduled chats** run a prompt at set times in a project on a chosen account. Each run is an ordinary chat. The owner can open it, read it and continue it exactly where it left off, on the same or the other account. A schedule is a huddle made from existing components: a calendar or interval trigger feeding an interactive agent node.

The owner's words set the bar. "Continuing my chats exactly where they left off matters more to me than anything else here." "There is no tolerance for the app lag." "Make sure it uses as little resources in the background as possible." So every run is a normal resumable chat, every popover opens from cached data, nothing polls where an event exists, and nothing runs when the features are unused.

Out of scope: calling Anthropic's API, Claude Code's own scheduled tasks, headless runs, one-off schedules (D18), schedules in code projects (open question 5), the panel on the phone (open question 15), and Claude Docs and Sheets copies in `docs/` (open question 16).

## 2. What exists today

### 2.1 Artifacts in chat projects

- Known: chat project creation seeds `artifacts/INDEX.md` with `# Artifacts` and the header `| Title | Local file | Link | Publishing account |` plus its separator row (`daemon/src/worktrees/chat-project.ts:20-21`, `CHAT_ARTIFACT_INDEX`). The project is a fresh `git init` with an unborn `main` (`chat-project.ts:12`, the module comment, and `:231-232`, `createChatFolder`).
- Known: the assistant style tells Claude to keep that index (`daemon/src/agents/claude-code/chat-project.ts:44-47`, entries of `LINES`, joined into `CLAUDE_ASSISTANT_STYLE` at `:55`). It covers "a document, a page, a diagram, a plan, or code meant for reuse" (`:44`), so rows may name files that are not HTML. It tells Claude to leave the link empty until it is published (`:45`).
- Known: the standing rules include exporting Claude Docs and Sheets copies into `docs/` (`daemon/src/agents/claude-code/shared/standing-rules.ts:24`, `CLAUDE_STANDING_RULES`), reading the current version of a published artifact and saving it over the local copy before changing it (`:25`), and republishing from the local file as a new artifact when this account cannot update it (`:26`).
- Planned (phase 3, `docs/roadmap/memory-and-history.md`, D14 and section 4): an artifact that cannot be read gets a row with an empty local file, and a recovered artifact's row names `<label> (Claude app)` as the publishing account, with the original link or nothing. Recovered files are `artifacts/<n>-<slug>.<ext>`, so they may be `.jsx`, `.svg` or other types. When a type is not HTML or Markdown, phase 3's `CONTINUE.md` has Claude keep that source, write a self-contained HTML page beside it and point the row at the HTML file (section 4.7 there). So a phase 3 row names another type only until Claude reaches that step, or when the step failed. Rows written by hand or by other chats may still name any type. `INDEX.md` keeps its four columns.
- Known: `.puddle/` is excluded from Git in Puddle's repositories (`daemon/src/worktrees/manager.ts:90,129`, the `WorktreeManager.excludePuddleDir` calls).
- Known: the chat view recognises `claude.ai/artifact/<id>` and `claude.ai/code/artifact/<uuid>` links (`shared/src/api/artifacts.ts:22-58`, `artifactLinkOf`, moved there from the web by phase 3's M2 on 2026-12-15) and shows them as an `ArtifactCard` that opens through `openBrowserLink`.
- Known: grep finds no use of `CLAUDE_CODE_ARTIFACT_AUTO_OPEN` anywhere in the repository.
- Docs, https://code.claude.com/docs/en/artifacts (re-read 2026-12-13, paraphrased):
  - A new artifact Claude publishes in response to a prompt the user types can go through without a permission prompt or classifier review.
  - Outside `bypassPermissions` mode, Claude asks first in plan mode, when the publish declares runtime capabilities, for a publicly shared artifact, in a turn started by a session-scoped scheduled task (Claude Code's own feature, not Puddle's) rather than a typed prompt, for a file it cannot read without approval, and in Manual or acceptEdits mode for file changes it cannot make without approval.
  - Another session updates an existing artifact when given its URL. The Editor role exists only on Team and Enterprise. On Pro, Max and Ultra plans artifacts are private to the publisher until shared.
  - Links look like `https://claude.ai/code/artifact/<uuid>`, optionally with a `#anchor`.
  - After the first publish Claude prints the URL and the browser opens to the new page. `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0` stops that. A prompt sent through Remote Control opens no tab on the host.
  - Artifacts are off by default under `-p`, the Agent SDK, MCP and the GitHub Action.
  - The source must be `.html`, `.htm` or `.md`, UTF-8 (or little-endian UTF-16 by byte-order mark), at most 16 MiB rendered. A file at a path that names a network host is refused without being read.
  - Reading a shared artifact can save its full source locally.
  - It can be disabled with `enableArtifact: false`, `CLAUDE_CODE_DISABLE_ARTIFACT=1` or a deny rule for `Artifact`.
- Docs, https://github.github.com/gfm/ (tables extension, read 2026-12-13): a body row with fewer cells than the header gets empty cells inserted, and with more cells "the excess is ignored". A GFM renderer therefore hides a malformed row.

### 2.2 Reading files from the web

- Known: `GET /api/worktrees/:sid/file` reads one file (`daemon/src/http/routes/worktrees/worktree-files.ts:75-98`, `worktreeFileRoutes`). The tree route lists one directory, not a subtree (`:62-72`). So a cached root tree shows `artifacts/`, not the file inside it.
- Known: a directory target uses the nil session id with `?root=` (`daemon/src/http/routes/worktrees/worktree-shared.ts:14-29`, `NO_SESSION`, application 12.4). So a project-keyed read of `artifacts/INDEX.md` needs no new route.
- Known: `useWorktreeFile` refetches on window focus (`web/src/lib/queries/worktree-queries.ts:118`) and has an opt-in 3 s live poll (`:125`). Its comment says the daemon has no file watch (`:96-127`, `useWorktreeFile`). `useWorktreeTree` is at `:76`.
- Known: the web status stream is `wsManager.onStatus` (`web/src/lib/transport/ws.ts:414`, `WsManager.onStatus`), handled at `:669-693` (the `status` case), with `transcript-changed` at `:738`.
- Known: navigator modes are files, search, changes and worktrees (`web/src/features/workspace/sidebar/NavigatorSidebar.tsx:33-52`, `SidebarMode` and `MODES`). The persisted `sidebar_mode` is a strict zod enum, `files`, `diff`, `history`, `changes`, `search` and `worktrees` (`shared/src/api/workspace/ui-state.ts:212-214`, `uiStateSnapshotSchema`). The daemon parses stored UI state with it (`daemon/src/db/stores/profile-states.ts:45`, `ProfileStateStore.parse`), and so do desktop window snapshots (`shared/src/desktop/windows/arrangements.ts:40`). The web maps unknown values to `files` (`NavigatorSidebar.tsx:47-52`, `normalizeSidebarMode`), but the shared schema rejects them.
- Known: the chat project home has a header tray with Instructions and New chat (`web/src/features/chat/projects/ChatProjectHome.tsx:56-75`, `ChatProjectHome`).
- Known: `chatList` drops archived sessions and `kind: 'huddle'` placements only (`web/src/features/chat/projects/chat-projects.ts:81-90`, `chatList`). A spawned agent is `kind: 'agent'`, so it is listed as a chat. `huddle_id` is set only on huddle placements (`shared/src/api/agents/sessions.ts:96-98`, `sessionSchema`).
- Known: a session's `title` wins over `agent_title` (`web/src/lib/session-display.ts:28-30`, `sessionDisplayName`).
- Known: a stopped chat shows Resume in its composer (`web/src/features/chat/composer/ChatComposer.tsx:24,149`, `ChatComposer`).
- Known: session creation already accepts `title`, `prompt` and `skip_permissions` (`shared/src/api/agents/sessions.ts:252-254`, `createSessionRequestSchema`). A chat's launch prompt is the given prompt alone (`daemon/src/sessions/service.ts:908-913`, the `preamble` in `SessionService.create`).
- Known: the remote connector allows `GET /api/worktrees/<uuid>/(tree|file|resolve|preview-asset)` (`connector/src/policy.ts:39-44`, `routes`, and `daemon/src/security/profile-access.ts:238-254`, `profileAccessMiddleware`) and no huddle route. New local routes are denied to remote leases by default (`profile-access.ts:257`). But the remote app renders `PhoneWorkspace` (`web/src/features/remote/ConnectedHost.tsx:18,150`), and `NavigatorSidebar` is used only by the desktop workspace and explorer.

### 2.3 Huddles

- Known, triggers:
  - Interval: `intervalMs` from 1 s to 24 h with `missed` set to `coalesce`, `skip` or `catch-up` (`shared/src/runtime/huddle/triggers/interval.ts:5-9`, `huddleIntervalSettingsSchema`).
  - Calendar: `timeZone`, one `time` as `HH:MM`, `weekdays` 1 to 7 and the same `missed` setting (`shared/src/runtime/huddle/triggers/calendar.ts:5-15`, `huddleCalendarSettingsSchema`).
  - Calendar date (calendar 2): `months` and `day` (`calendar.ts:22-36`, `huddleCalendarDateSettingsSchema`).
  - Date: one instant (`calendar.ts:16-21`, `huddleDateSettingsSchema`).
- Known: an owner arms one `setTimeout` for its earliest deadline, capped at 24 h. With no deadline it arms nothing (`daemon/src/runtime/huddle/triggers/controller.ts:72-93`, `HuddleTimerController.schedule`).
- Docs: coalesce delivers one event for all due occurrences, and skip still delivers the latest one. Clock changes are reconciled when the owner next wakes (`docs/huddle.md:196-209`). So there is no setting that runs nothing after missed occurrences.
- Known: the Spawn agent template takes project, worktree, provider, account, mode, a static title and a prompt (`shared/src/huddle/templates/agents/spawn.ts:19-35`, `spawnAgentComponent`). It spawns, asks once, emits the reply as `turn` and returns the reply as `completed` with the handle (`:49-59`, `spawnAgentSource`).
- Known: the host resolves only parameters whose editor is `project`, `agent` or `account` (`daemon/src/huddle/execution/resources.ts:24-73`, `huddleResourceBindings`). The spawn project must be the huddle's own project (`:27-36`). The account must be an explicit, logged-in account in the same profile (`:53-73`). A plain boolean node parameter is invisible to the host until the worker calls spawn. The editor enum has `boolean` and no permissions kind (`shared/src/api/huddle/contracts.ts:90-106`, `huddleParameterSchema`).
- Known: only a provider whose adapter declares `scriptedTurns` can be a huddle agent. Start and Apply refuse another (`resources.ts:46-50`). The host spawn service refuses it (`daemon/src/huddle/operations/spawns/service.ts:65-66`, `HuddleAgentSpawns.spawn`). Since K24 every automated ask needs `scriptedTurns` as well as full native synchronisation (`daemon/src/runtime/controller/programme-turns.ts:47-54`, `RuntimeProgrammeTurns.inspect`). Claude Code, Codex, OpenCode and Gemini CLI declare it. Antigravity, added in K23, does not (`daemon/src/agents/antigravity/index.ts:108`, the `antigravity` module comment, and `docs/acceptance/integration.md:1977`).
- Known: the host spawn service waits up to 120 s for readiness (`spawns/service.ts:38`, `readyTimeoutMs`). It creates the session with `join_worktree`, no separate branch or worktree, and passes no `skip_permissions` (`:70-82`). It then polls at most every 100 ms (`:83-99`). The creation goes through ordinary `SessionService.create`, so every launch check applies to a spawn, the login guard of 2.5 included.
- Known: permissions are skipped only when the request says `true` and the adapter, profile and account all allow it (`daemon/src/sessions/service.ts:2516-2526`, `evaluateSkip`). Accounts carry `skip_permissions_default` (`shared/src/api/agents/accounts.ts:5-14`, `accountSchema`). So a spawned chat always asks permission questions today. The session stores the choice and every later launch reuses it (`service.ts:2629-2633`, `launchAgent`). Auto-continue moves a skipping session only to an account that also skips (`daemon/src/sessions/migration/auto-continue.ts:60-64`, the module comment, and `:415-421`, `AutoContinue.decide`).
- Known: the huddle operation bridge supports attach and ask only (`daemon/src/runtime/huddle/operations/mailbox.ts:89`, `HuddleOperationMailbox.binding`).
- Known: execution limits are `concurrency`, `maxTurns`, `maxAgents`, `timeoutMs` (1 s to 24 h, default 1 h), `maxQueuedEvents`, `maxDailyExecutions` (default 100), `maxDailyAgentSpawns` (default 32), `maxInvocations` (default 512), `queue`, `triggerAdmission` and `cleanup` (`shared/src/api/huddle/definitions.ts:54-83`, `huddleDefinitionSchema`). `cleanup` is `stop-owned` or `retain-owned` (`:82`).
- Known: cleanup maps `retain-owned` to released and anything else to pending (`daemon/src/runtime/huddle/state/spawn-cleanup.ts:27-60`, `request`). It is requested when an execution is interrupted or fails (`state/ledger.ts:147`, `interrupt`) and for every execution on halt (`execution/scheduler.ts:61`, `halt`), never on success. `docs/huddle.md:474-485` says successful executions keep their agents.
- Known: human input during an automated ask ends that ask with "Human input interrupted the automated turn" and leaves Claude's turn running (`daemon/src/agents/interactive/control.ts:58-62`, `InteractiveControl.input`). Cancelling an ask writes the adapter's interrupt key into the terminal (`control.ts:153-158`, the `abort` handler in `InteractiveControl.ask`).
- Known: every Start launches a new owner with a new runtime id and a fresh ledger directory (`daemon/src/runtime/huddle/lifecycle/launch.ts:106-120`, `launchHuddleOwner`). Start refuses while an unreleased or unresolved owner exists (`launch.ts:97-101`). Reboot recovery copies the retained ledger into the successor and refuses one over the cap (`daemon/src/runtime/huddle/recovery/seed.ts:144-150`, `copyHuddleRecoverySeed`), so recovery carries the whole history forward.
- Known, retention caps that nothing reclaims:
  - Host spawn bindings are capped at 32 per execution, 1,024 per owner and 10,000 per host (`daemon/src/huddle/operations/spawns/store.ts:19`, `HUDDLE_SPAWN_LIMITS`). A spawn past a cap throws "Huddle spawn binding retention is full" (`store.ts:130-133`, `HuddleSpawnStore.bind`). Nothing deletes from `huddle_runtime_spawns`. The only references are the two migrations, the store and two reads (`daemon/src/db/migrations/048-huddle-runtime-spawns.ts:6`, `migration048`, `049-huddle-spawn-outcomes.ts:5-7`, `migration049`, and `daemon/src/db/stores/runtimes.ts:145,162`, `RuntimeStore.unstartedHuddleSessions` and `huddleSpawnedSessions`).
  - Host turn bindings are capped at 1,000 per execution, 16,384 per owner and 65,536 per host, retained "until operation-aware collection exists" (`daemon/src/huddle/operations/turns/limits.ts:1-2`, `HUDDLE_TURN_BINDING_LIMITS`, with the refusal at `turns/store.ts:135-140`, `HuddleTurnStore.bind`).
  - The owner ledger refuses writes past 16,384 records or 64 MiB with "Huddle retained state capacity exceeded" (`daemon/src/runtime/huddle/state/database.ts:17-21`, `HUDDLE_STATE_LIMITS`, and `:213-215`, `HuddleStateDatabase.put`). It has no delete path (grep finds no `DELETE` under `daemon/src/runtime/huddle`).
  - CLAUDE.md (Housekeeping, migration 48 paragraph) says to retain consumed mappings under bounded admission and not to evict them to permit another spawn (paraphrased). This is a deliberate upstream rule.
  - A missing mapping means a new creation is allowed (`store.ts:114-116`, the `record` callback). That is why the store's rule, "Missing/lost replies never authorise another creation" (`store.ts:30`, `HuddleSpawnStore`), depends on keeping the row.
- Known: the history request has no `limit`. It pages forward from `after` (`shared/src/api/huddle/execution.ts:97-121`, `huddleHistoryRequestSchema`), at most 256 rows a page (`execution.ts:173-189`, `huddleHistoryPageSchema`), so page one is the oldest execution. The agent identity exists only on operation records (`execution.ts:146-167`, `huddleHistoryAgentSchema`), reached through executions, then invocations, then operations. Recorded reads copy the ledger's main and WAL files into private scratch, up to 128 MiB and 256 MiB (`daemon/src/runtime/huddle/state/readers/database.ts:25-28`, `HUDDLE_READER_LIMITS`).
- Known: `huddle_runtime_spawns` holds `owner_runtime_id` and `session_id` for every spawn (`store.ts:134-147`), and `runtime_bindings.launch_session_id` names the huddle placement of each owner (`daemon/src/db/migrations/029-runtime-bindings.ts:13`, `migration029`). So the host can find a placement's runs without any owner.
- Known, routes under `/api/huddle`:
  - authoring (`daemon/src/http/routes/execution/huddle/authoring.ts`, `huddleAuthoringRoutes`): availability (`:39`), GET definition (`:56`), create (`:96`), PUT definition (`:137`)
  - execution (`execution.ts`, `huddleExecutionRoutes`): runtime GET with `include_trigger_inspection` (`:47,58`), start (`:112`), apply (`:124`), auto-start (`:136`), rearm (`:148`), interrupt (`:172`), stop (`:184`), recorded history (`:232`), live history (`:244`)
- Known: the trigger report carries `next_at` (`shared/src/api/huddle/triggers.ts:38`, `huddleTriggerReportSchema`). Start and auto-start bodies are `huddleStartSchema` and `huddleAutoStartSchema` (`shared/src/api/huddle/execution.ts:64-67,75-78`).
- Known: the create template enum is `manual` and `review-loop` (`shared/src/api/huddle/authoring.ts:18-21`, `huddleCreateSchema`). The install template enum includes `spawn-agent` (`shared/src/api/huddle/templates.ts:6-26`, `huddleInstallTemplateSchema`). Starters are in `shared/src/huddle/templates/graphs/catalogue.ts:4-17` (`huddleStarters`).
- Known: availability swallows the real error and always returns "Select an installed runtime with huddle support and an available runtime lifetime" (`daemon/src/huddle/control/service.ts:53-57`, `unavailable`, and `:69-83`, `HuddleService.availability`). The reply is a strict schema (`shared/src/api/huddle/authoring.ts:39-45`, `huddleAvailabilitySchema`). The Windows refusal text, "Huddles are not available on Windows hosts yet", never reaches the client (`daemon/src/runtime/lifecycle/launcher.ts:246-252`, `refuseWindowsHuddle`). On Windows the availability call refuses at `launcher.ts:286`, before any supervisor or registry work (`launcher.ts:283-294`, `checkHuddleAvailable`). On other hosts each call inspects the supervisor and reads the boot id (`:438-440`, `lifetime`). Once A19 lifts the Windows refusal, each call there would also run `reg.exe` twice (`shared/src/node/installation/boot.ts:36-44`, `queryRegistry`, and `:66-71`, `windowsBootIdentity`).
- Known: a definition location must match a `listWorktrees` entry (`control/service.ts:303-345`, `HuddleService.atLocation`). A chat folder with an unborn `main` is listed as the primary worktree (`daemon/src/worktrees/manager.ts:121-127`, `WorktreeManager.attachShared`), and tests cover it (`daemon/test/http/chat-projects-routes.test.ts:373`, `daemon/test/sessions/unborn-sessions.test.ts:12`). A chat project accepts `join_worktree` equal to its folder (`daemon/src/worktrees/chat-project.ts:265-279`, `assertChatShared`).
- Docs and code: auto-start recovers an armed, opted-in run when the daemon starts after a verified reboot. It defaults off and Apply preserves it (`docs/huddle.md:592-605`). Startup recovery skips every owner whose recorded boot equals the current one (`daemon/src/runtime/huddle/recovery/startup.ts:31`, `recoverHuddlesAtStartup`).
- Known: same-boot crash recovery exists on Linux (cgroup containment, `daemon/src/runtime/huddle/recovery/containment.ts`) and macOS (coalition containment, `recovery/containment/darwin.ts`, CLAUDE.md application 28.24). `docs/huddle.md:642,655` still says macOS keeps reboot-only recovery, which is stale.
- Known: the host dispatcher subscribes to `reconciler.on('changed')` (`daemon/src/huddle/operations/dispatch/service.ts:62-68`, `HuddleAgentDispatcher.start`). The reconciler emits it on every ordinary runtime event page and state observation in the project (`daemon/src/runtime/controller/reconcile.ts:287-293`, `RuntimeReconciler.publish`, and `:1038`, `reconcile`), so chatting in a project with an armed huddle causes owner page requests. Each change rescans every huddle in the project from cursor 0 across the ask, spawn and lifecycle lanes. The three lanes share four page passes per scan (`service.ts:125-126`, `scan`), rescheduled every 250 ms while more remain (`:108-247`, `schedule` and `scan`). After a full sweep the cursor returns to 0 (`:214-235`), because earlier rows change state later, for example a spawn whose cleanup turns pending when its execution fails. The owner's `spawn-page` walks every retained operation (`daemon/src/runtime/huddle/operations/spawns/mailbox.ts:117-143`, `HuddleSpawnMailbox.page`). This work grows with history.
- Known: ordinary runtimes are charged at least 40 MiB from a host memory allowance of min(8 GiB, RAM / 4) (`daemon/src/runtime/resources/host/policy.ts:9-20`, `initialHostMemoryCapacity`, and `:22-36`, `runtimeEssentialMemoryBytes`). That a huddle owner is charged comparably is inferred.
- Known: grep finds no heartbeat or `setInterval` in the runtime transport or huddle owner, except the Filetree and Git trigger subscriptions, which schedules do not use.
- Known: the huddle IDE polls the runtime every 3 s while focused (`web/src/features/huddle/execution/queries.ts:39`, `useHuddleRuntime`).
- Known: the IDE's Start and run composes several requests with no retry (`web/src/features/huddle/execution/start-and-run.ts`).

### 2.4 Windows

- Known: `refuseWindowsHuddle` (`daemon/src/runtime/lifecycle/launcher.ts:242-253`) refuses huddles in `selectedHuddleRelease` (`:255`), `checkHuddleAvailable` (`:286`), `recoverHuddle` (`:303`) and `launchHuddle` (`:399`).
- Known: "A huddle owner answers no pipe challenge" (`daemon/src/runtime/huddle/transport/client.ts:82-88`, `HuddleOwnerClient.open`). Runtime pipes prove themselves with challenge and proven messages under runtime 1.3 (`docs/acceptance/windows-native.md:375-395`).
- Known: `daemon/src/runtime/huddle/` is 88 TypeScript files and about 11,500 lines (counted with `find` and `wc` at `aab1128e`). None of it has run as a live owner on Windows, because both launch and connection refuse first.
- Known: `daemon/test/windows-gate.txt` lists 40 huddle-related test files, including `daemon/test/huddle/triggers/calendar.test.ts`, `intervals.test.ts`, `schedules.test.ts` and the custom trigger worker. The owner, lifecycle, recovery, operations and workers suites under `daemon/test/huddle/` are absent from it. K20 to K25 added 35 gate entries, none of them huddle files. Huddle tests live under `daemon/test/huddle/`, and there is no `daemon/test/runtime/huddle/`.
- Docs: huddle owner workers need stop discipline on Windows (`docs/roadmap/windows-native.md:228-231`). Workers get `SIGTERM`, then `SIGKILL` after 250 ms (`daemon/src/runtime/huddle/workers/process.ts:156-157`, `startHuddleWorker`).
- Known: the Windows boot identity is derived from `MachineGuid` and the memory manager's `BootId` counter in the registry (`shared/src/node/installation/boot.ts:60-86`, `windowsBootIdentity`, and `:133-136`, `readHostBootIdentity`).
- Docs: Puddle runs as the signed-in user, started at logon, not at boot (`docs/roadmap/windows-native.md:59-60`). "Logoff, reboot and Fast Startup end everything, and boot identity alone does not detect a Fast Startup shutdown" (`windows-native.md:268-270`). Its open question 4 asks how a Fast Startup shutdown is told apart from an unreachable owner (`:286-288`).
- Known: the Claude hook dispatcher on Windows is node-based (`daemon/src/agents/claude-code/jobs/hooks.ts:73-76`, `installClaudeHookDispatcher`).

### 2.5 Limits, trust and environment

- Known: auto-continue reads the limits owners reported (`runtime_limits`) and acts after the limited turn ends, on `waiting_input` or `exited` (`daemon/src/sessions/migration/auto-continue.ts:45-75`, the module comment above `AutoContinue`, and `:376-440`, `AutoContinue.decide`). Migration accepts exited and interrupted sessions (`migration/service.ts:341,446`, `migrateSessionAccount`). Nothing filters out huddle-spawned chats, and its checks do not look at stop intent (inferred from reading `auto-continue.ts:376-440`, `AutoContinue.decide`).
- Known: `folderTrustOutlook(deps, adapter, source, target, folder)` needs a source account whose acceptance is copied. It returns trusted when the target already accepted, asks when the target is unreadable or may be busy, and carried only when the source accepted (`daemon/src/sessions/migration/folder-trust.ts:37-61`, `accountMayBeBusy` and `folderTrustOutlook`). `carryFolderTrust` writes only into an idle target (`:63-91`). Both decline with `asks` when either account's config directory was not created by Puddle (`:93-96`, `owned`, which calls `assertPuddleOwnedConfigDir`). The adapter hooks are `FolderTrustHooks { read, carry }` (`daemon/src/agents/adapter.ts:129-142`). On 2026-12-11 the owner confirmed that trust carries across the owner's accounts for the same folder.
- Known: every create and resume runs the login guard before anything spawns (`daemon/src/sessions/service.ts:829`, in `create`, and `:2325-2357`, `assertLoggedIn`). It reuses a positive answer from the last 60 s, else asks the agent. For Claude that is `claude auth status` with a 15 s timeout (`daemon/src/agents/claude-code/index.ts:833`, `readAuthStatus`). Since K21 a check that does not answer refuses with 409 `account_logged_out` and leaves the stored flag as it was. A logged-out answer clears the flag and refuses. In `create` no session row exists yet when either refusal comes.
- Known: the Claude adapter's `env(account)` returns only `CLAUDE_CONFIG_DIR` (`daemon/src/agents/claude-code/index.ts:206-208`, `claudeCode.env`). Every launch, first or later, builds its command with `env: {}` (`daemon/src/sessions/service.ts:2646-2655`, `launchAgent`). The owner merges the launch command's env below the adapter's (`daemon/src/runtime/execution/agent.ts:145-154`, `RuntimeAgent.prepare`).
- Known: since K22 an adapter may declare `unsetEnv`, names taken out of the agent's environment after every layer, command overrides included. Since K23 a name ending in `*` takes out a whole prefix (`daemon/src/agents/adapter.ts:595-605`, `AgentAdapter.unsetEnv`). The owner applies it when it spawns the agent PTY (`daemon/src/runtime/host.ts:460`, `RuntimeHost.spawn`). A selected release must declare the runtime agent capability `accountEnv: 1` before such an adapter launches (`shared/src/runtime/capabilities.ts:30-33,48`, `runtimeAgentCapabilitiesSchema`). The Claude adapter declares no `unsetEnv`.
- Known: a resume checks skip permissions again. When the profile gate or the account opt-in has closed, it turns skip off for good and says so (`daemon/src/sessions/service.ts:1540-1550` and `:1610-1622`, `resumeSpawn`). Since K25 an adapter with `promptsRestoreRefusal` refuses such a resume instead (`daemon/src/agents/adapter.ts:617-627`, `AgentAdapter.promptsRestoreRefusal`). Codex declares it. Claude does not.
- Known: since K20 the chat view reads a call left open by a stop, and the records Claude Code writes for it when the conversation goes on, as one conversation (`daemon/src/agents/claude-code/transcript/synthetic.ts:37-51`, `isClaudeNoResponseReply` and `isClaudeInterruptedDenial`).
- Known (CLAUDE.md, independent provider attention): attention is cleared on a deliberate stop. A stop sent right after a run's last turn could therefore swallow its idle notification (inferred).
- Known: a chat project's chats share its one folder (`daemon/src/worktrees/chat-project.ts:254-280`, `CHAT_SHARED_MESSAGE` and `assertChatShared`), so a scheduled run, a republish chat and the owner's live chat can edit `artifacts/INDEX.md` at the same time.
- Known: chat project creation seeds `.claude/settings.json` with the output style key (`daemon/src/agents/claude-code/chat-project.ts:57-64`, `CLAUDE_CHAT_SETTINGS` and `SEED`).

## 3. Design

### 3.1 The panel

The panel is a navigator mode called Artifacts (D1). It appears in chat projects, and in any project whose cached root tree has an `artifacts` directory. The tree route lists one directory, so the root tree shows the folder, not the file inside it. Showing the mode therefore costs no request. A project with `artifacts/` and no `INDEX.md` shows the empty state.

The panel is desktop only in this phase (D26). The phone renders `PhoneWorkspace`, which has no navigator.

The chosen mode is not saved in the shared UI state (D23). `sidebar_mode` is a strict enum that the daemon, older clients and desktop snapshots parse, so a new value would be a wire change that older parties reject. While Artifacts shows, the snapshot keeps `files`, and the renderer remembers the Artifacts choice per project for the life of the window.

It reads `artifacts/INDEX.md` through the existing file route (D2). Chat projects use the directory target with the project folder as root. Other projects use the open session's worktree. Nothing new is read and nothing is written.

It refreshes:

- when the mode opens
- on window focus (the query already does this)
- when any session in the project reaches the end of a turn (`waiting_input`, `exited` or `interrupted`) on `wsManager.onStatus`
- after Puddle itself saves the file in the editor

There is no poll and no daemon watcher. The cost is a short lag when something outside Puddle edits the file while the window stays focused and no turn ends. The next focus or turn end catches it.

Each artifact shows as one row, with no boxes (`HUMANS.md:21`, `:27`):

- its title, which opens the current link in the browser
- the local file, which opens in a Puddle tab with the existing preview
- the publishing account label, matched to a profile account when it can be (D4)

Some rows are incomplete by design, and the panel says so in plain words rather than as errors:

- An empty link reads "Not published". The row action reads Publish (3.3).
- An empty local file reads "No local copy". Such a row is never grouped with another, and it offers no publish action, with the reason "No local copy to publish from".
- A local file that is not `.html`, `.htm` or `.md` offers no publish action, with the reason "Claude Code publishes only HTML and Markdown files" (open question 12).

Rows that share a non-empty local file form one artifact with a publication history. The lowest row is the current link, because the republish prompt and the assistant style ask Claude to add rows at the end of the table (3.3). Older links fold under a Disclosure named "Earlier links".

Row actions sit in a tray on the selected or focused row and in the row's context menu, so they never depend on hover (`HUMANS.md:35`).

Empty states:

- No file: "No artifacts yet."
- File with only a header: the same.
- Unreadable file: the file route's error message, with Open file.

Malformed rows show in place with their line number, the raw line in monospace and the reason ("3 cells, the header has 4 columns: Title, Local file, Link, Publishing account"). They are never dropped.

### 3.2 Parsing INDEX.md

A pure web module parses the file (D3). It is a small line parser, not the Markdown renderer, because GFM pads and truncates rows silently (2.1).

The rules:

- Strip a BOM and accept CRLF.
- Find the first table whose header names a title column and a link column. Accept header aliases in any order, case-insensitively:
  - title: title, name
  - local file: local file, file, source, path
  - link: link, url, artifact
  - account: publishing account, account, published by
- Tolerate extra columns and show them nowhere.
- Report any other table as "Not read: this table has no Title and Link columns", with its line.
- Skip separator rows. Split cells on unescaped pipes outside code spans, and unescape `\|`.
- A row whose cell count differs from the header is malformed, with its line and raw text.
- An empty link cell and an empty local file cell are valid and shown as in 3.1.
- A link cell may hold a bare URL, `[text](url)` or `<url>`. It is checked with the artifact link matcher, which phase 3's M2 already moved into `packages/shared/src/api/artifacts.ts`, so the daemon uses the same one. A link that does not match is shown as written, marked "Not an artifact link", and still opens if it is `https`.
- Normalise the local file to forward slashes, relative to the project root. A path that escapes the root with `..` or is absolute is marked and never opened.
- Read at most 2000 rows and report how many more there are. The file read itself is already size-bounded by the route.

### 3.3 Publish, republish and update

Every row action creates a new chat in the project on a chosen account (D5). Puddle composes its first message and Claude does the work.

The popover holds:

- the artifact's title and local file
- an account select. It defaults to the other logged-in Claude account in the profile when the row's label matches one account, otherwise to the account of the most recently active chat in the project.
- the action, which follows from the row and the account:
  - **Publish** when the row has no link
  - **Update in place** when the chosen account is the row's matched publisher, with the line "This account published it, so it can update the same link."
  - **Republish** otherwise, with the line "Edits made to the old page in the browser are not in the local file." When the matched publisher is logged in, that line offers **Save the live page first**, which starts a chat on the publisher instead (mode `save-live`).
- the action button and Cancel

The row's label matches a profile account when it equals that account's label (D4). A Claude app row never matches. Its label ends in ` (Claude app)`, or its link has the app shape `claude.ai/artifact/<id>` (2.1). Such a row offers only Republish, or Publish when it has no link, and never Update in place or Save the live page first. That holds until real Claude shows the Artifact tool can read and update a Claude app artifact. Phase 3's fact H4 covers reading only.

It opens at once from cached accounts and the parsed row, with no request.

The action calls a new local/SSH route, `POST /api/projects/:id/artifacts/chats`, with `{ mode, worktree, file, account_id, title, link? }`, where `mode` is `publish`, `republish`, `update` or `save-live`. The daemon:

1. checks the worktree is registered for the project and the file is inside it, a regular file and not a link, ends in `.html`, `.htm` or `.md`, and is at most 16 MiB. `update`, `republish` and `save-live` need a `link` that the shared artifact link matcher accepts. `update` and `save-live` refuse a Claude app link.
2. checks the account belongs to the profile and its adapter offers the hook. It then runs the launch checks with `SessionService.preflightLaunch` and `recordLogin` true, built by phase 3's M16a, which runs the login check a launch runs (2.5). `assertLoggedIn` stays private. A signed-out account, or a check that does not answer, refuses with 409 `account_logged_out` before anything is written. An adapter that refuses the launch, for example because its CLI version cannot be read, refuses with 409 `agent_launch_failed`.
3. checks folder trust (D12). The source is the most recently active logged-in account of the same provider in the profile whose recorded answer for the folder is accepted. With two accounts of one provider, this is the account phase 3's continue dialogue names as the other account whenever a carry is possible. Phase 3 lets Claude ask when no carry is possible, where this route refuses. The outlook then decides:
   - trusted: go on
   - carried: carry it through the adapter hook as account switching does, then go on
   - no accepted source: refuse with 409 `folder_trust_required` and "Open a chat in this project on `<label>` once and answer the trust question."
   - the target may be busy: refuse with 409 `folder_trust_required` and "Puddle cannot record folder trust for `<label>` while it is in use. Answer the trust question in a chat on `<label>`, or try again when it is idle."
4. asks the Claude adapter's new `artifactChatPrompt` hook for the first message
5. calls `SessionService.create` with a title by mode ("Publish: `<title>`", "Republish: `<title>`", "Update: `<title>`" or "Save live page: `<title>`") and that prompt, the same way a new chat is made. Its login guard (2.5) runs again before the session row exists. It reuses step 2's positive answer while that is under 60 s old, so it normally adds no second check.

The prompts, all in the Claude adapter:

- **Publish**: publish `<file>` as a new artifact. Re-read `artifacts/INDEX.md` just before editing it, fill in that row's link and account label, and reply with the link.
- **Republish**: publish `<file>` from the local file as a new artifact. Do not read or update the old link (D22). Re-read `artifacts/INDEX.md` just before editing it, append one row at the end of the table with the same title and local file, the new link and the account label, keep the old row, and reply with the new link.
- **Update in place**: follow the standing rule and read the live page first. If it has changes the local file lacks, show them and ask before saving over the local file. Then publish the local file to the same link and reply with it. Leave `INDEX.md` alone unless the label is wrong.
- **Save live page**: read the live page and show how it differs from the local file. Ask before saving over the local file, and do not publish.

The assistant style for new chat projects gains one line beside `:45`: "Re-read `artifacts/INDEX.md` just before editing it, and add new rows at the end of the table." Existing chat projects keep the style they were seeded with (whether Puddle refreshes seeded styles is not checked).

The new chat opens focused in chat view. The owner sees:

- the artifact card in the chat as soon as Claude publishes
- the panel's row change at the end of the turn, with the old link under Earlier links
- the existing idle notification if the window is not focused

A lost reply is not retried. The popover says "The request may have started a chat. Check the chat list." and invalidates the session list.

### 3.4 A schedule is a huddle

Each schedule is one huddle in the project (D6). Its graph has exactly two nodes and one edge:

- a trigger, either `puddle.trigger.calendar`, `puddle.trigger.calendar-date` or `puddle.trigger.interval`
- a Scheduled chat node (3.5)

A huddle of exactly that shape is shown as a schedule. Any other shape is an ordinary huddle, editable in the huddle IDE. There is no marker field. If the owner edits a schedule into another shape in the IDE, it stops showing as a schedule and keeps working as a huddle.

Pause is Stop, so a paused schedule has no process at all. An armed schedule is one owner process with one timer, asleep between runs (3.15 gives its real cost).

### 3.5 The Scheduled chat node

A new editable node template, `puddle.agent.scheduled-chat`, is derived from Spawn agent's source (D7). It lives under `shared/src/huddle/templates/agents/` and is published through the existing template installer.

Parameters: project, worktree, provider, account, name, prompt, time zone, title time (a boolean the form sets for interval cadences) and skip permissions, which uses the new `permissions` editor (3.9). Mode is fixed to interactive.

Its run:

1. builds the title from the name and the trigger event's `scheduledAt`, formatted in the schedule's time zone with en-GB `Intl.DateTimeFormat`. Calendar cadences give "Morning brief, Sun 13 Dec". Interval cadences add the time, "Morning brief, Sun 13 Dec 08:00", because several runs share a day.
2. spawns the chat with that title, interactive mode and the skip setting
3. asks the prompt once
4. returns only the agent handle. It emits no `turn` and returns no reply output, so the reply is not retained again in node outputs (D21). The reply lives in the chat's own transcript. The ask's operation outcome still records it once (inferred).

Provider is a parameter filled by the form from the account, so no provider id is fixed in shared code. Start, Apply, the spawn and every ask refuse a provider without `scriptedTurns` (2.3), so the node can never name Antigravity.

### 3.6 Runs land as normal chats

A run's chat is an ordinary `kind: 'agent'` session in the project's own folder. So it appears in the chat list (`chat-projects.ts:81-90`, `chatList`), opens in chat view, resumes from the composer when stopped (`ChatComposer.tsx:149`), moves between accounts with phase 1, and auto-continues at a usage limit. A run chat that is later stopped mid-call and then continued reads as one conversation (2.5, K20). Its title is set at creation and wins over Claude's own title (`session-display.ts:28-30`, `sessionDisplayName`), so the dated name stays and tells runs apart.

Each run is its own chat, so an hourly schedule adds 24 chats a day to the chat list (open question 13).

The schedule row links to its latest run through a new host read keyed by the huddle placement (D24, A11). The host already records every spawn's owner and chat in `huddle_runtime_spawns` (2.3), so the read needs no owner, no history paging and no ledger copy.

### 3.7 Finished runs and cleanup

A new cleanup policy, `stop-completed`, gives the behaviour a schedule needs (D8):

- A successful execution stops its spawned chat once the reply is in. The chat stays, with its transcript, and resumes from the composer.
- A failed, timed-out or interrupted execution keeps its chat live. This covers a run the owner took over by typing, because that ends the automated ask with an error.
- A huddle Stop never stops earlier runs' chats.
- A replacement runtime is never stopped. This already holds for exact cleanup.

Before sending the stop, the host does two things:

- It checks the run's chat for a usage limit that auto-continue has not yet decided, or an auto-continue claim (`auto-continue.ts:56-58`, the module comment above `AutoContinue`). If either exists, it skips the stop and records the cleanup as released, leaving the chat to auto-continue or to its limit banner (D25). A stop never races a switch to the other account.
- It waits until the chat's idle attention condition has been claimed for delivery, for at most 30 s. The end-of-run notification then reaches the owner (inferred mechanism, proven by A8's failing test).

A limit that auto-continue refused only for capacity is decided. It holds a stored second decision for the earliest reset (K13, `daemon/src/sessions/migration/redecision.ts:23-38`, and `auto-continue.ts:70-75`). So the stop goes ahead, and the second decision still fires at the reset, on the source or by a switch. Its checks accept an exited chat (`redecision.ts:440-455`, `valid`). Owner use cancels it: typing, a prompt answer or a session event outside a fixed passive list (`migration/owner-activity.ts:9-29` and `:61`, `OwnerActivity`). A cleanup stop must not count as owner use. It goes through `RuntimeControls.stop` (`huddle/operations/spawns/service.ts:175`), which records a stop request and, as read, no session event of its own (`runtime/controller/controls.ts:205-251`). Whether the exit that follows records only passive events is inferred, and A8's failing test proves it. If it does not, the cleanup stop runs inside `OwnerActivity.during` (`owner-activity.ts:85`), as auto-continue's own acts do. Keeping the chat live instead would hold an idle Claude process for up to seven days (`redecision.ts:41`, `REDECIDE_MAX_AHEAD_MS`).

`retain-owned` would leave one live Claude process per run until the owner stopped it. `stop-owned` would stop a chat the owner had taken over and would stop running chats on Pause.

### 3.8 Account and usage limits

The account is fixed per schedule (D9). Puddle never falls back to another account (CLAUDE.md, puddlang conventions). The form defaults to the account of the most recent chat in the project.

At a usage limit the run's chat is an ordinary chat:

- With auto-continue on, phase 1 moves it to the other account when the turn ends. It works on exited sessions too (`migration/service.ts:341,446`, `migrateSessionAccount`).
- Without it, the chat shows the existing limit banner with "Continue on…".

The automated ask ends when the limited turn ends, so the execution finishes. Whether it reads as success or failure depends on what the hook reports at a limit (fact F4). Either way the chat is not stopped before auto-continue decides. A failure leaves it live, and a success with an undecided limit skips the stop (3.7). After a refusal for capacity the stop goes ahead, and the second decision relaunches the chat at the reset (3.7).

The next scheduled run still uses the schedule's account. If that account is still limited, that run hits the limit again and follows the same path. Changing the account is an edit.

The account must also still be signed in when a run starts. Start and Apply read only the stored flag (`resources.ts:65-70`, `huddleResourceBindings`). Each run's creation goes through the login guard (2.5), so a signed-out account, or a sign-in check that does not answer, fails the run before any session exists. A logged-out answer also clears the flag, so the next Start or Apply refuses with `huddle_account_unavailable` until the owner signs in again. An armed schedule keeps its timer. Spawn admission needs the stored flag, so while it is clear each run fails there with "Huddle spawn account/project is no longer available" and no login check runs (`daemon/src/huddle/operations/spawns/store.ts:57-64`, the dispatch check in `HuddleSpawnStore.bind`). Once a sign-in sets the flag again, the next scheduled run goes ahead with no Resume or Apply. A check that did not answer leaves the flag, and the next run asks again. A failed run leaves no chat. Whether it should raise a notification of its own is open question 4.

### 3.9 Permissions, trust and the browser

**Permissions (D11).** The Scheduled chat node declares its skip parameter with a new `permissions` parameter editor (`shared/src/api/huddle/contracts.ts:90-106`, `huddleParameterSchema`). `huddleResourceBindings` evaluates it at Start and Apply against the node's declared account, with the same rule as `evaluateSkip`: requested, adapter capability, profile gate and account opt-in. It refuses with `huddle_skip_unavailable` before launch. The spawn request gains an optional `skip_permissions`, and the host spawn service checks it again with `evaluateSkip` at creation.

The form's checkbox is filled from the account's `skip_permissions_default` (`HUMANS.md:72`, empty fields hold real values). It is disabled with the reason when skipping is not allowed. When it is off, the form says: "A run stops at its first permission question and Puddle notifies you." When it is on, the form says: "Each run's chat keeps this setting, so continuing it later also skips permission questions." The session stores the choice and every later launch reuses it (`sessions/service.ts:2629-2633`, `launchAgent`), and auto-continue moves such a chat only to an account that also skips. This holds while the profile gate and the account opt-in stay open. If either closes, the next resume turns skip off for good and says so (2.5). Claude declares no `promptsRestoreRefusal`, so that resume is not refused.

**Folder trust (D12).** At Start and Apply, when the owner is present, the host runs `folderTrustOutlook` for the schedule's account and folder with the source defined in 3.3, and carries trust when it can. It refuses with `huddle_folder_trust_required` and the matching message when there is no accepted source or the account may be busy.

At spawn time the host only reads the schedule account's recorded answer. It never carries there, so nothing writes an account's agent files while nobody is present:

- accepted: create the chat
- anything else: the run fails before any session exists, with "Folder trust for `<label>` is missing. Open the schedule and press Resume to record it."

Without this check a trust dialog would block readiness until the 120 s deadline and fail the run.

**The browser (D13).** Unattended chats set `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0`, so a scheduled run never opens a browser page on the host's desktop. A new optional Claude adapter hook, `unattendedEnv()`, returns that variable. Its names must be disjoint from the adapter's `unsetEnv`, prefix entries included, because the owner takes those out after every layer (2.5). The Claude adapter has no `unsetEnv` today. A new `unattended` flag on the session (a new migration) is set by the spawn service at creation. While it is set, every launch of that chat puts the hook's values into the launch command's env (`sessions/service.ts:2646-2655`, `launchAgent`, now `env: {}`). That covers creation, an auto-continue relaunch at a usage limit and a boot auto-resume, all of which happen with nobody present. The flag is cleared durably on the first human input to the chat or an explicit owner Resume, before the relaunch. A running process keeps the environment it launched with until its next launch.

The owner already merges command env (`runtime/execution/agent.ts:145-154`, `RuntimeAgent.prepare`), and every independent owner has done so. So no runtime protocol or capability change is expected (inferred, proven by A7's failing test). K22 needed the capability `accountEnv: 1` because older owners dropped a new environment behaviour. A7 adds no new owner behaviour, only a value in the command env.

### 3.10 Overlap, admission and timeouts

The schedule's execution limits are (D10):

- `concurrency: 1`, `maxAgents: 1`, `maxTurns: 1`
- `queue: 'drop'` and `triggerAdmission[trigger] = { policy: 'drop', maxQueuedEvents: 1 }`, so an occurrence that comes while a run is going is dropped and recorded in history as cancelled with its reason
- `timeoutMs: 86_400_000`, the 24 h maximum
- `maxDailyExecutions` and `maxDailyAgentSpawns` set to the cadence's daily occurrences plus 2
- `cleanup: 'stop-completed'`

Timeouts are long on purpose. Cancelling an ask writes the interrupt key into the terminal (`control.ts:153-158`, `InteractiveControl.ask`), so a short timeout would cut off a Claude that is still working. A run stuck on a permission question therefore blocks later runs until the owner answers or 24 h pass. The owner is notified, and the schedule row shows "Waiting for you" with a link to the chat.

### 3.11 Reboot and sleep

Auto-start is on for schedules, shown as a ticked checkbox in the form (D14). On Linux and macOS, after a verified reboot the daemon restores armed opted-in schedules when it next starts. Occurrences missed while the machine was off run once, because both `coalesce` and `skip` deliver one event (2.3). Schedules use `coalesce`.

Windows is different until A21 lands. The daemon starts at logon, and startup recovery skips any owner whose recorded boot equals the current one (`recovery/startup.ts:31`, `recoverHuddlesAtStartup`). A logoff ends every process without a new boot, and boot identity alone may not detect a Fast Startup shutdown (`docs/roadmap/windows-native.md:268-270`). After either, the owner is gone but its record is unresolved. Start refuses while an unresolved owner exists (`launch.ts:97-101`, `launchHuddleOwner`), and reboot recovery needs a changed boot id, so the schedule stays stopped until a full restart (inferred from the code, fact F12). On a Windows 11 laptop with Fast Startup on, the ordinary Shut down is a Fast Startup shutdown (inferred). So on Windows the form's reboot box reads "Start again after a full restart", with the line "Signing out, or Shut down with Fast Startup on, stops schedules until the next full restart."

Sleep is not a reboot. The owner process sleeps with the machine and its timer fires on wake. The missed occurrences then coalesce into one run (docs, `docs/huddle.md:196-209`). Whether a Windows timer fires promptly on wake is fact F10.

An owner that crashes on the same boot recovers on Linux and macOS through containment (2.3). On Windows it has no recovery until the next full restart. The schedule row then reads "Stopped unexpectedly. It starts again after the next full restart." (D16, open question 8).

### 3.12 The form

"New scheduled chat" opens a dialogue from the chat project home's header tray and from the palette. It fades and grows like other dialogues (`HUMANS.md:54`) and opens at once from cached data.

Fields:

- **Prompt**, multiline.
- **Name**, holding the prompt's first line until the owner edits it.
- **When**:
  - every day, weekdays, or chosen days, at a time (calendar)
  - monthly on a day (calendar date)
  - every N hours, from 1 to 24 (interval, D18)
- **Time zone**, filled with the browser's resolved zone and editable from `Intl.supportedValuesOf('timeZone')`.
- **Account**, from logged-in Claude accounts in the profile.
- **Skip permission questions** (3.9).
- **Start again after a reboot**, ticked, worded for Windows as in 3.11.

The project is the current project, shown as text rather than chosen, because the spawn project must be the huddle's own (`resources.ts:27-36`, `huddleResourceBindings`). From the palette, the owner picks the project first.

A sentence under the fields describes the schedule, for example "Runs every weekday at 08:00 Europe/London on Personal". The next run time comes from the owner's `next_at` once it is armed. The browser does not recompute schedules, because civil-time rules are daemon-only (Temporal).

Create runs in the browser (D19):

1. create the huddle from the `scheduled-chat` starter
2. PUT the definition with the form's settings
3. Start with the saved digest
4. enable auto-start with `expected: false`

It stops at the first failure with no retry. Its message says what exists, for example "Saved but not started. Open it to start." A lost reply invalidates the queries and says to check before acting again.

Availability is fetched once per page session and cached, refetched only after a reconnect, never on each home mount. Its reply gains an opt-in `code` (A14), so the reason shown is the real one, for example "Scheduled chats are not available on Windows hosts yet" before A19. If huddles are unavailable, New scheduled chat shows the reason in place instead of opening a form that would fail.

### 3.13 List, pause, edit and delete

The chat project home gains a Scheduled section listing schedules in the project, with nothing shown when there are none. Each row shows:

- the name
- the cadence sentence
- the next run as an absolute local date and time, for example "Mon 14 Dec, 08:00", with no relative words, so nothing goes stale at midnight and no clock timer re-renders it
- the latest run's chat as a link, with "Waiting for you" when that chat is waiting on a question, read from the cached session list

Row actions sit in a tray on the selected or focused row and in the row's context menu, never only on hover (`HUMANS.md:35`): Pause or Resume, Edit, Delete, and Open in huddle editor.

The queries for each row:

- GET definition (shape and settings)
- runtime with `include_trigger_inspection=true` (state and `next_at`)
- the runs read (A11, latest run)

None of them polls. They are invalidated by status events for the huddle placement and for new sessions in the project, which is when `next_at` or the latest run can change.

The actions (D15):

- **Pause** is Stop. When a run is going, a confirmation says "A run is going. Pausing now interrupts its reply. The chat stays."
- **Resume** is Start with the inspected saved digest, then auto-start, because a fresh Start defaults it off. Start also records folder trust (3.9).
- **Edit** opens the same dialogue filled from the definition. Save PUTs the definition with the expected digest, then Applies when armed. Apply keeps auto-start and running executions.
- **Delete** is Stop, then archive the huddle placement. The definition files stay under `.puddle/huddle/<id>/`, Git-excluded, and the archived huddle stays in the sidebar's archived list.

### 3.14 Chat projects as huddle projects

Huddles accept a chat project (D17). The huddle's worktree is the folder itself, which `assertChatShared` accepts as `join_worktree` (`worktrees/chat-project.ts:265-279`, `assertChatShared`). The definition location check needs the folder in `git worktree list --porcelain`, and an unborn `main` is listed as the primary worktree (`manager.ts:121-127`, `WorktreeManager.attachShared`), with existing tests (2.3). Spawns use `separate_branch: false` and `separate_worktree: false`, which a chat project requires.

What is untested is `HuddleService.create`, save and Start for a definition in a chat project folder. A12's test covers it.

### 3.15 Background cost

When the features are unused nothing exists (D20). There is no schedule process, no timer, no watcher and no poll.

The panel costs one bounded file read on open, focus and turn end, and only while the mode is mounted.

An armed schedule is a full Node owner process with its own SQLite ledger and a host memory grant. Ordinary runtimes are charged at least 40 MiB of the host allowance (2.3), and a huddle owner is inferred to be charged comparably. It has one timer that wakes at most once per occurrence or once a day (`controller.ts:85-93`, `HuddleTimerController.schedule`) and one idle IPC connection, with no heartbeat (2.3). M0 measures an idle owner on Linux before A12, and D6 stands only if that number is small. Its cost on Windows is fact F9.

During a run, creation starts one `claude auth status` for the login guard unless a positive answer from the last 60 s exists (2.5). The spawn readiness loop then polls every 100 ms for up to 120 s, and then the chat is a normal chat. After a successful run the chat's Claude process stops.

Today the host dispatcher wakes on every ordinary chat event in the project and rescans from cursor 0, so chatting beside an armed schedule causes owner page requests that grow with history (2.3). A9 fixes that before schedules ship.

The schedule UI never uses the huddle IDE's 3 s runtime poll, and availability is fetched once per page session (3.12).

### 3.16 History retention

Huddle history is never reclaimed today (2.3). An hourly schedule that is never paused reaches the 1,024 spawns per owner cap in about 43 days, and every huddle spawn on the host stops at 10,000 (inferred from the caps). Long replies reach the 64 MiB ledger cap sooner. Reboot recovery carries the whole ledger into the successor. Each failure would surface as a failed run deep inside the owner, with nothing in the form to explain it.

So A10 reclaims settled history (D21). It relaxes the upstream rule to retain consumed mappings, so it needs the owner's recorded decision (open question 14) and a CLAUDE.md change in the same commit. The rules:

- The owner reclaims, oldest first, executions that have ended, whose every spawn cleanup is confirmed or released and whose outcomes it holds durably. It keeps the newest 16 executions (a figure to settle in A10).
- It then reports the reclaimed operation ids, and the host deletes their spawn and turn mappings and records a tombstone for each in one transaction. A host request for a reclaimed operation is refused and never treated as a new creation, so a lost reply still never authorises a second chat (`store.ts:114-116`, `HuddleSpawnStore.bind`).
- Mappings of owners with clean retirement evidence and no recovery successor are reclaimed too, which keeps Pause and Resume from filling the host cap.
- The newest mapping per huddle placement is kept, so the latest run link (A11) survives.
- Recovery copies only retained state.

The Scheduled chat node already keeps replies out of its outputs (3.5).

## 4. Decisions

**D1. The panel is a navigator mode.** Reason: it sits beside the open chat and the file it describes, it works in code projects too, and it shows only when there is something to show (`HUMANS.md:27`). Alternatives: a section of the chat project home, which hides it once a chat is open, or a top-bar popover, which hides it behind a click.

**D2. Read with the existing file route and refresh on events, with no watcher.** Reason: no new wire, and the events that change the index (a turn ending, a save, returning to the window) already reach the web. Alternative: a daemon `fs.watch` with a WebSocket hint. That is more exact, but it adds a watcher per project and a protocol change, and Windows watchers have their own failure modes.

**D3. A dedicated tolerant parser, not the Markdown renderer.** Reason: GFM pads and truncates rows silently (2.1), and the brief forbids dropping a malformed row. Alternative: render the table with the Markdown renderer. That is simpler but hides errors.

**D4. The account cell is a label.** Reason: Claude writes what it knows, and Puddle has no record of which account published. The prompts state the label, so new rows match. Alternatives: tell every chat its account label through session-start context, or derive the publisher from transcripts. Both are open question 6.

**D5. Row actions start a new chat through a thin daemon route.** Reason: the chosen account may differ from the open chat's, a new chat keeps the open conversation untouched, and the daemon owns file validation, trust carry and the Claude-specific prompts beside the standing rules. Alternatives: send the message into the open chat when it is idle and on the chosen account, which mixes a side task into the owner's conversation. Or use the ordinary create route from the web with a prompt (it already accepts one), which puts validation and Claude-specific text in the browser.

**D6. One huddle per schedule, if M0 shows an idle owner is cheap.** Reason: Pause is Stop with zero cost, each schedule has its own auto-start and history, and one schedule's fault never stops another. It also extends existing parts as the brief asks. Alternatives: one huddle per project holding every schedule, which costs one process per project but makes pause an Apply. Or a new daemon scheduler, which duplicates the huddle timer, ledger and recovery. If M0 shows a large idle cost, revisit before A12.

**D7. A new Scheduled chat node template.** Reason: it needs a dated title, a fixed interactive mode, the skip setting, and outputs that retain no reply, and the form needs a stable node to fill. Alternative: stock Spawn agent with a static title. Runs would then be indistinguishable in the chat list, and each reply would be retained twice.

**D8. A new `stop-completed` cleanup policy.** Reason: neither existing policy fits (3.7). Alternative: keep the newest run live and stop older ones, which is open question 1.

**D9. The account is fixed per schedule.** Reason: CLAUDE.md forbids silent account fallback, and phase 1 already handles limits. Alternative: choose an account per run by remaining usage, which needs usage data Puddle does not trust and would be a fallback.

**D10. Drop while busy, with a 24 h timeout.** Reason: a scheduled prompt run twice in a row is rarely wanted, and cancellation interrupts Claude (`control.ts:153-158`, `InteractiveControl.ask`). Alternatives: coalesce, which queues one run behind the current one. Or a timeout equal to the gap between occurrences, which would cut off long runs.

**D11. Optional skip on huddle spawns, through a `permissions` parameter editor checked at Start, Apply and spawn.** Reason: unattended runs that write files otherwise stop at the first question, and a plain boolean is invisible to the host until spawn time. The existing gate and account opt-in keep it the owner's choice. Alternative: write narrow allow rules into the project's `.claude/settings.json`. Chat projects already seed that file (`chat-project.ts:57-64`, `CLAUDE_CHAT_SETTINGS`), but allow rules would apply to every chat in the folder, not only scheduled runs, and the owner may edit the file. That is open question 2. Another alternative, checking only at spawn time, would fail runs that Start could have refused.

**D12. Carry folder trust only when the owner is present, and only read it at spawn time.** Reason: a trust dialog would block readiness and fail the run after 120 s, the owner confirmed trust carries between the owner's accounts, and writing agent files with nobody present could race a live session. The source is the most recently active account whose answer is accepted, because a schedule has no natural source account. Alternative: refuse only, which makes the owner open a chat on each account first.

**D13. Unattended chats set `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0` through an adapter hook, for as long as a persisted flag says nobody has taken over.** Reason: a run must never pop a browser page onto the host's desktop, and auto-continue and boot resume relaunch with nobody present. The hook keeps the Claude-specific name in the adapter. Alternatives: set it only in the creation command, which loses it on unattended relaunches, or set it for every Puddle chat, which changes attended chats too. That is open question 10.

**D14. Auto-start is on for schedules, with coalesce.** Reason: a schedule that silently stops after a reboot defeats its purpose. On Windows it covers only a full restart until A21. Alternative: off by default, as for ordinary huddles (`docs/huddle.md:594-595`).

**D15. Pause is Stop, Resume is Start plus auto-start, Edit is PUT plus Apply, Delete is Stop plus archive.** Reason: each maps to one existing route, and pause costs nothing. Alternative: pause by Interrupt, which keeps the owner process alive.

**D16. Schedules on Windows need a Windows huddle owner.** Reason: the owner is the scheduler, and the refusal is a proof gap, not a design gap. A17 sizes that work before anything is promised. Alternative: a daemon-side scheduler fallback for Windows. That is a second scheduler to keep correct, and open question 8.

**D17. Chat projects need no huddle change.** Reason: both checks pass in code and the unborn listing is already tested (3.14). Alternative, only if A12's test fails: accept the registered chat folder without Git in `control/service.ts:303-345` (`HuddleService.atLocation`).

**D18. Recurring schedules only, interval at least 1 hour.** Reason: a one-off leaves an armed owner with nothing due until something stops it, and huddles have no self-stop. Sub-hour chats would spend usage quickly. Alternatives: one-off runs with a self-stop (open question 7), and a shorter interval (open question 9).

**D19. Creation is composed in the browser.** Reason: each step is an existing route with its own guarantees, and the IDE's Start and run already sets the pattern. Alternative: one daemon route that creates, saves and starts. It is atomic for the user, but adds wire and a second composition.

**D20. Nothing runs when unused, and an armed schedule is one owner process asleep between runs.** Reason: the owner's resource rule. Alternative: an always-on daemon scheduler, which costs something even with no schedules.

**D21. Reclaim settled huddle history, with host tombstones.** Reason: without it a schedule stops after a bounded number of runs (3.16). Needs the owner's decision because it relaxes an upstream rule. Alternatives: rotate the owner every N runs, which resets the owner cap and ledger but never the 10,000 host cap. Or leave the caps, which ends every schedule after about 1,000 runs on one owner.

**D22. Republish never reads the old page, and Update in place does.** Reason: on Pro and Max another account cannot read a private artifact (2.1, fact F13), and the brief scopes republish to the account that cannot update. When the chosen account is the publisher, it can follow the standing rule (`standing-rules.ts:25`, `CLAUDE_STANDING_RULES`), update in place and keep the link. The remaining deviation is that a cross-account republish may miss edits made in the browser, so the popover warns and offers Save the live page first on the publisher. Alternative: always read first, which fails or prompts on the other account.

**D23. The Artifacts mode is not saved in shared UI state.** Reason: `sidebar_mode` is a strict enum that older daemons, clients and desktop snapshots reject, so a new value is a wire change with no gain beyond remembering a sidebar choice. Alternative: add `artifacts` to the enum with one additive application protocol minor.

**D24. The latest run comes from the host's spawn mappings.** Reason: one cheap indexed read answers it, while history pages forward from the oldest execution, needs three collections and copies ledgers for recorded owners (2.3). Alternative: history with `include_agent`, which grows with history and breaks the no-lag rule.

**D25. A pending usage limit beats `stop-completed`.** Reason: auto-continue must decide a limited chat, and a stop racing it could leave the chat stopped on a limited account. A limit refused only for capacity is already decided, and its second decision accepts an exited chat, so that stop goes ahead (3.7). Alternative: stop first and let auto-continue migrate the exited chat, which works on paper but leaves the order to timing.

**D26. The panel is desktop only in this phase.** Reason: the phone renders `PhoneWorkspace`, which has no navigator, so a phone panel is a separate package. Alternative: reuse the parser in the phone's Files view now (open question 15).

## 5. Files Puddle writes

- Huddle definitions under `<project>/.puddle/huddle/<random-hex-id>/`: `huddle.json`, `layout.json` and the Scheduled chat node source, through the existing creation, save and template paths. `.puddle/` is Git-excluded.
- Folder trust, only through the Claude adapter's existing `carry` hook, for an account directory Puddle created, and only while the owner is present (D12).
- The assistant style seeded into new chat projects, with one more line (3.3). It is already Puddle's file.
- Nothing else. The panel and the popover write nothing. Claude writes `artifacts/` and `INDEX.md` in its own chats.

## 6. Hard rules

- Puddle never calls Anthropic's API and never publishes, reads or updates an artifact. Claude does that in an interactive chat on the official binary.
- Puddle never reads credential files and never touches a config directory it did not create.
- Every new REST shape is a zod schema in `packages/shared` with a protocol bump in the same commit.
- The prompts, the unattended env and trust handling live only under `daemon/src/agents/claude-code/`.
- New routes are local/SSH-only. Remote access needs review in `connector/src/policy.ts` and `daemon/src/security/profile-access.ts`.
- No account fallback. A schedule uses its account or fails visibly.
- No retry after an uncertain mutation, in the browser or the daemon.
- No polling where an event exists. Popovers open from cached data.
- No upstream invariant is relaxed without the owner's recorded decision and the CLAUDE.md change in the same commit (A10).
- Windows is first class: no `/bin/sh`, junction-aware paths, and node-based helpers.

## 7. Windows notes

- Huddles are refused on Windows today (`launcher.ts:242-253`, `refuseWindowsHuddle`), so schedules need A17 to A21. The panel and the row actions work on Windows from A1.
- A17 runs the owner, lifecycle, recovery, operations and workers suites on Windows first and sizes the rest. The runtime is about 11,500 lines that have never run as a live Windows owner (2.4), so A18 to A21 may split further.
- The owner pipe must answer the runtime 1.3 challenge before the daemon sends it anything (A18), reusing `daemon/src/runtime/transport/launch-authority.ts`.
- Workers need Windows termination. There is no `SIGTERM` to a process tree, so stop through the owner's job or a tree kill with positive exit evidence (A20).
- Reboot recovery uses the registry boot id (`boot.ts:60-86`, `windowsBootIdentity`). Logoff and Fast Startup shutdowns need the answer to roadmap question 4 (A21). Until then the form says schedules come back only after a full restart (3.11).
- Same-boot crash recovery stays restart-only on Windows. A Job Object with kill-on-close could give containment proof like cgroups, but that is not designed here (open question 8).
- The interactive ask relies on the node-based hook dispatcher (fact F7).
- Paths in INDEX.md may use backslashes, and the parser normalises them.
- New Windows tests go under `daemon/test/huddle/`, where the existing huddle tests are.

## 8. Remote and mobile

- The panel is desktop only in this phase (D26). The connector already allows the file read it needs (`connector/src/policy.ts:39-44`, `routes`), so a phone panel needs only a web package (open question 15).
- The row actions and every schedule route stay local/SSH-only in this phase. The remote UI hides them. Remote runs still land as normal chats the phone can open.
- Allowing remote row actions later needs an entry in `connector/src/policy.ts`, a profile check in `security/profile-access.ts` and denial tests for neighbouring routes.

## 9. Wire and database changes

The baseline is application protocol 28.86. Each item below adds one additive application protocol minor in its package, taking the next free number when that package lands. Each has a `PROTOCOL.md` entry and a `SPEC.md` change in the same commit:

- `POST /api/projects/:id/artifacts/chats` with `artifactChatSchema` and its reply, plus the error `folder_trust_required` (A3). The artifact link matcher is already in `shared/src/api/artifacts.ts`, moved there by phase 3's M2 (not a wire change).
- the error `huddle_folder_trust_required` on huddle Start and Apply (A5)
- `'permissions'` in the huddle parameter editor enum (`shared/src/api/huddle/contracts.ts:90-106`, `huddleParameterSchema`), optional `skip_permissions` on `puddlangSpawnSchema` (`shared/src/api/agents/puddlang.ts:14-25`) and the huddle spawn request, and the error `huddle_skip_unavailable` (A6). The web gates the editor on this minor, as other huddle features are gated.
- `'stop-completed'` in the `cleanup` enum (`shared/src/api/huddle/definitions.ts:82`, `huddleDefinitionSchema`) (A8)
- `GET /api/huddle/:profile/sessions/:sid/runs` with `huddleRunsSchema`, `{ latest: { session_id } | null }` (A11)
- `'scheduled-chat'` in the create template enum (`shared/src/api/huddle/authoring.ts:18-21`, `huddleCreateSchema`) and the install template enum (`shared/src/api/huddle/templates.ts:6-26`, `huddleInstallTemplateSchema`) (A12)
- an optional `code` on the unavailable availability reply (`shared/src/api/huddle/authoring.ts:39-45`, `huddleAvailabilitySchema`), sent only when the request says `include_code=true`, so older strict clients keep the old shape (A14)

Not a wire change: the Artifacts navigator mode, because it is never saved in `sidebar_mode` (D23).

Runtime: the baseline is runtime protocol 1.3. Each of A6, A8, A9 and A10 adds one new optional huddle capability in `shared/src/runtime/huddle/capabilities.ts`, each with a `PROTOCOL.md` entry. Their working names are `spawnOptions: 1` (A6), `completedCleanup: 1` (A8), `quietPaging: 1` (A9) and `reclaim: 1` (A10). Older owners keep working, and graphs needing a capability are refused at Start and Apply on owners without it. The runtime protocol does not change for A7 (inferred). A18 may need one additive runtime protocol minor for the huddle challenge, settled there.

Database: the baseline is migration 058. Each item below is a new migration, numbered when its package lands:

- `sessions.unattended` (A7)
- tombstones for reclaimed huddle operations, keyed by owner runtime id and operation id (A10). Deleting `huddle_runtime_spawns` rows needs no schema change, because nothing references that table.

## 10. Work packages

Every package carries its own `SPEC.md`, `CHANGELOG.md` and acceptance doc lines in the same commit, plus `PROTOCOL.md` when it changes wire, as the Docs line says. A package that changes the huddle SDK runs both `node scripts/build-huddle-types.mjs --check` and `node scripts/build-huddle-testing.mjs --check`. Each confirmed F fact is recorded in the Claude adapter comment with the Claude Code version checked, and in a changelog line. Every new protocol minor, runtime capability and migration takes the next free number when its package lands (section 9).

**A0. Design and acceptance docs.** Goal: the design lands before code. Files: `docs/roadmap/artifacts-and-schedules.md` (this document), `docs/acceptance/artifacts-and-schedules.md` with empty rows for A1 to A22, M0 to M11 and F1 to F13. Wire: none. Docs: none beyond these. Failing first: the lint and token checks already run. Browser: no. Real Claude: nothing. Depends on nothing.

**A1. INDEX.md parser.** Goal: turn `artifacts/INDEX.md` text into artifacts, malformed rows and unread tables, losing nothing. Files: `web/src/features/artifacts/index-parser.ts`. Wire: none. Docs: acceptance line. Failing first: `web/test/artifacts/index-parser.test.ts` covers the seeded header with no rows, header aliases in another order, an extra column, an escaped pipe and a pipe inside a code span, a short row and a long row each reported with line and raw text, a second table with other headers reported as not read, `[t](u)`, `<u>` and bare links, a non-artifact link marked, an empty link read as not published, two rows with an empty local file kept apart, a `.jsx` local file marked not publishable, a phase 3 row with `<label> (Claude app)` as account and a row with a `claude.ai/artifact/<id>` link each marked as a Claude app row, a `..` path and an absolute path marked, backslashes normalised, CRLF and BOM, 2001 rows giving 2000 plus one more, and two rows sharing a file grouped newest last. Browser: no. Real Claude: nothing. Depends on A0.

**2026-12-20, A1 deviations.** Where the landed code or the build differs from the text above:

- The parser is two files. `index-cells.ts` beside `index-parser.ts` holds cell splitting and the link and local file readers, so neither passes about 300 lines.
- `CHAT_ARTIFACT_INDEX` is at `daemon/src/worktrees/chat-project.ts:22-23`, not `:20-21` (2.1). Its text is as quoted.
- Phase 3 as landed writes no `<label> (Claude app)` account. Recovered rows have an empty Publishing account (`daemon/src/history/continue/lines.ts:253-257`, `indexRow`), and pulled rows are told to leave it empty (`daemon/src/agents/claude-code/continue.ts:135`). So a recovered app artifact is a Claude app row only by its `claude.ai/artifact/<id>` link. The parser still marks the label suffix, for rows written by hand.
- A second table that also has Title and Link columns is reported with its own reason, "Not read: only the first table with Title and Link columns is read", because the 3.2 reason would be false for it.
- As in GFM, a table ends at a blank line or the start of another block, not at the first line without a pipe. Such a line under the table is reported as malformed instead of dropped. A table inside a fenced code block is not a table.
- A local file cell that resolves to the project root itself, such as `.`, is marked as naming no file, with the reason "The local file names no file".
- Malformed rows count toward the 2000-row bound, so the bound limits work for any file.
- Rows are grouped by exact path, so letter case matters on Windows too.
- No `SPEC.md` or `CHANGELOG.md` line, because nothing the owner can use changes until A2. The `CLAUDE.md` repo map line stays with A16.

**2026-12-20, A1 review fixes.** Three more differences, from the review of A1:

- GFM reads no table when the separator row has another cell count. The parser still reads an index header (Title and Link columns) over such a separator, judges each row by the header and reports the separator as a malformed row with its line. A header without those columns over a mismatched separator is still not a table.
- A local file cell is read in the same `[text](path)` and `<path>` forms as a link cell, so a linked file is not read as a literal path.
- The BOM test now puts the BOM before a code fence, where only the strip keeps the fence recognised.

**A2. Artifacts navigator mode.** Goal: show the parsed index beside the chat and keep it fresh without polling. Files: `web/src/features/artifacts/ArtifactsNavigator.tsx`, `use-artifact-index.ts`, `NavigatorSidebar.tsx` (the mode, not saved in `sidebar_mode`), preview fixtures including a phase 3 index. Wire: none. Docs: SPEC §8 and §12, CHANGELOG Frontend, acceptance line. Failing first: `web/test/artifacts/use-artifact-index.test.tsx` shows the mode appears for chat projects and for a cached root tree with an `artifacts` directory without any request, the saved snapshot keeps `files` while Artifacts shows and round-trips through `uiStateSnapshotSchema`, one read on mount, a refetch on a status event reaching `waiting_input`, `exited` or `interrupted` for a session in the project and none for another project, none on a timer over 60 fake seconds, invalidation after an editor save, and no mode on `PhoneWorkspace`. Browser: yes. `test:preview` counts file requests while idle for 30 s (zero), checks a malformed row renders with its line, checks rows have no borders, checks "Not published" and "No local copy" rows, and checks the title opens the link and the file opens a tab. Real Claude: M3 confirms the panel updates when a turn writes INDEX.md. Depends on A1.

**2026-12-20, A2 deviations.** Where the landed code or the build differs from the text above:

- The test is `web/test/artifacts/use-artifact-index.test.ts`, not `.test.tsx`. The web project includes only `test/**/*.test.ts` and has no DOM library, so the hooks are not mounted. Their decisions are exported functions and query options, driven through a real QueryClient. "No mode on `PhoneWorkspace`" is an import-graph walk: PhoneWorkspace never reaches the mode or `NavigatorSidebar`, and a control walk from `Workspace.tsx` does reach the mode.
- Two more small modules: `artifacts-choice.ts` keeps the per-window choice, and `index-key.ts` holds the index path and query key so the file save in `lib/queries/worktree-queries.ts` can invalidate the read. That file now exports `worktreeTreeQuery` and `saveWorktreeFileMutation`, so the mode reads the cached root listing with the tree's own request and a test runs the real save.
- Choosing Artifacts writes `files` into the snapshot when it held another mode, so a reload lands on Files. Any other navigator request, a file reveal included, leaves Artifacts.
- The mode sits last in both trays, after Worktrees, so the other icons keep their places.
- Rows sharing a local file show once, with the newest row. Earlier links and the row action tray are left to A4, which owns them. The account label is shown as written and not matched (D4), since matching drives A4's popover.
- A repeat of the status a session last showed is not a new turn end. Status is read through `shownStatus`, as the rest of the web does during an account switch.
- `wsManager.onStatus` is at `web/src/lib/transport/ws.ts:432` and its `status` case at `:698`, not `:414` and `:669-693` (2.2).
- The browser check is the new `web/test/dev/artifacts.mjs` in `test:preview`. It records `window.open` instead of opening a page.

**A3. Artifact chat route.** Goal: one validated request starts a publish, republish, update or save-live chat on a chosen account. Files: `shared/src/api/artifacts.ts` exported from `shared/src/index.ts` (the schema beside the link matcher, which phase 3's M2 already moved there, so A3 does not move it), `daemon/src/http/routes/artifacts.ts`, `daemon/src/sessions/artifacts/chat.ts`, the launch checks through `SessionService.preflightLaunch` with `recordLogin` true (built by phase 3's M16a), a folder trust source helper beside `daemon/src/sessions/migration/folder-trust.ts` (A3 builds it: phase 3's M16a built only `ownFolderTrust`, the target account's own outlook, read only, and the optional `readWithin` hook, and left the source helper to this phase, contract C11), the `artifactChatPrompt` hook in `daemon/src/agents/adapter.ts` and `daemon/src/agents/claude-code/artifacts.ts`, the assistant style line in `daemon/src/agents/claude-code/chat-project.ts`, a remote denial test against `security/profile-access.ts`. Wire: new route and schemas, error `folder_trust_required`, one additive application protocol minor. Docs: SPEC routes and chat projects, `PROTOCOL.md`, CHANGELOG Daemon, acceptance line. Failing first: `daemon/test/sessions/artifacts/chat.test.ts` refuses a file outside the worktree, a symlink, `.txt`, a 17 MiB file, another profile's account, an adapter without the hook, `update` without a link or with a non-artifact link, and `update` or `save-live` with a Claude app link. A logged-out account and a sign-in check that does not answer each refuse with 409 `account_logged_out`, and an adapter launch refusal with 409 `agent_launch_failed`, before any folder trust is carried. It carries trust from the most recent accepted account, refuses with the "Open a chat" message when no account accepted, and refuses with the "in use" message when the target may be busy. It creates a session with the title per mode and a prompt naming the file, the label and "end of the table", the republish prompt never reads the old link, the update prompt asks before saving over the local file, and the route is refused over a remote lease. Browser: no. Real Claude: F1, F3, F13, M5. Depends on A0.

**2026-12-20, A3 deviations.** Where the landed code or the build differs from the text above:

- Application 28.98, the next after 28.97.
- More refusal codes than `folder_trust_required`: 400 `invalid_artifact_file` and `invalid_artifact_link`, each with `details.reason`, and `artifact_chat_unsupported`. A worktree not registered for the project reuses `unknown_worktree`, and another profile's account reuses `foreign_account`. `folder_trust_required` carries `details.reason`, `no_source` or `busy`.
- `publish` refuses a link. `republish` needs a link the matcher accepts, but the prompt never holds it.
- The reply is `{ session }`, the ordinary session shape, with status 201.
- Two more modules: `sessions/artifacts/file.ts` checks the worktree and the file, and the source helper is `sessions/migration/folder-trust-source.ts` (`folderTrustSource` and `carryForLaunch`), beside `folder-trust.ts`, which is unchanged.
- "Most recently active" is the newest `last_activity_at` of the account's session rows. A source is read by its stored logged-in flag, with no sign-in check, since nothing launches on it. A target whose record cannot be read, or whose config folder Puddle did not create, refuses with the "Open a chat" message.
- A chat project's chat is created without `join_worktree`, as New chat does. Any other project's chat joins the chosen worktree.
- The account and project are read again after the sign-in check's wait, and the prompt is composed again with the current label.
- The file symbolic link test runs on POSIX only, since Windows needs developer mode for a file link. A junction to a folder on the way is refused and tested on both.
- The remote lease test passes on the default deny in `security/profile-access.ts`, which now ends at `:317`, not `:257` (2.2). `SessionService.create` sends a chat's prompt alone at `sessions/service.ts:896-898`, not `:908-913` (2.2). `FolderTrustHooks` is `agents/adapter.ts:129-153`, with `readWithin` (2.5).

**2026-12-20, A3 review fixes.** A review of the landed route found what the text above left open:

- The prompt holds only the canonical address built from the link's id, never the link as written, and the request schema refuses a control character in the link.
- The prompt names the title as "the index title" inside backticks, with its backticks removed. One more refusal: 400 `artifact_prompt_unsafe` on a Windows host where the agent starts through cmd.exe and the title or label holds `%`, `!` or `"`.
- The request's worktree must be absolute, and on Windows a drive path, never a share or device path. It is matched by spelling against the listed worktrees and their real paths, and never resolved on disk itself.
- The create's refusals that need no write come before the carry too: a worktree on no branch (`detached_worktree`, or `chat_folder_off_branch` in a chat project), a chat project's other worktree (`chat_project_shared`), the Windows prompt budget measured on the text the create sends, concurrency note included, and the free-space admission. Only a worktree changed between the checks and the create can still refuse after the carry.
- The trust source search reads the target and each candidate through the adapter's capped `readWithin` at 4 MiB, the cap phase 3's M16a chose, when the adapter offers it. A larger record is no source, and a target past the cap refuses with `no_source`.

**A4. Row action popover and publication history.** Goal: the owner publishes, republishes or updates from a row and sees the result in the panel. Files: `web/src/features/artifacts/ArtifactActionPopover.tsx`, `ArtifactRow.tsx`, `queries.ts`. Wire: uses A3. Docs: SPEC §12, CHANGELOG Frontend, acceptance line. Failing first: `web/test/artifacts/artifact-actions.test.tsx` defaults the account to the other account when the label matches and to the latest chat's account otherwise, picks Update in place when the chosen account is the publisher, Publish for a row with no link and Republish otherwise, offers Save the live page first only when the publisher is logged in, never matches a Claude app row to a publisher (by its label suffix or its app link) and so offers it only Republish, or Publish with no link, makes no request on open, sends once, opens the new chat focused, shows the "may have started" message after a lost reply without resending, shows the reason for a `.jsx` file and for no local copy, hides the actions on a remote transport and folds older links under the Disclosure. Browser: yes. The popover opens within one frame of the click in `test:preview`, and the actions are reachable on the selected or focused row and from the context menu without hover. Real Claude: M5, M5b. Depends on A2, A3.

**2026-12-20, A4 deviations.** Where the landed code or the build differs from the text above:

- The test is `web/test/artifacts/artifact-actions.test.ts`, not `.test.tsx`, for the reason A2 gives: the web tests have no DOM. The popover's decisions are pure functions in a fourth module, `artifact-actions.ts`, and the browser check mounts the popover itself.
- The row has one action button and one context menu item, both opening the popover. Its name reads "Publish…" for a row with no link and "Republish or update…" otherwise, since the action follows the chosen account. The context menu also offers Open link and Open local file.
- A row whose link is not an artifact link offers no action, with the reason "The link is not an artifact link, so it cannot be republished", since A3's route refuses such a link and Publish refuses any link. A profile with no logged-in Claude Code account shows "Sign in to a Claude Code account to publish".
- The default account, when the label names a publisher, is the account of the project's newest chat among the other logged-in accounts, else the first of them. With no other account it falls back to the newest chat's account, so the action reads Update in place.
- A refusal with the daemon's error envelope below 500 shows its message. Any other failure counts as a lost reply. Either way the popover sends nothing more, and opening it again is a fresh action.
- The worktree sent is the folder the index was read from: the chat project's folder, or the bound worktree (or browse root) of another project. A browse root that is not a registered worktree is refused by the route with its own message.
- Earlier links lists only the older rows of the same local file that hold a link.

**A5. Folder trust before huddle spawns.** Goal: a scheduled run never stalls on a trust dialog, and nothing writes agent files with nobody present. Files: `daemon/src/huddle/operations/spawns/service.ts`, the Start and Apply path in `daemon/src/huddle/execution/`, reusing A3's source helper and `sessions/migration/folder-trust.ts`, where phase 3's M16a added `ownFolderTrust` and the optional `readWithin` hook. Wire: error `huddle_folder_trust_required`, one additive application protocol minor. Docs: SPEC huddles, `PROTOCOL.md`, CHANGELOG Daemon, acceptance line. Failing first: `daemon/test/huddle/operations/spawns/folder-trust.test.ts` shows Start and Apply carry from the most recent accepted account, refuse with the message when no account accepted, and refuse with 409 when the target may be busy. At spawn time a trusted target creates the chat, an untrusted one fails the run with no session row, and `carry` is never called. Browser: no. Real Claude: F5. Depends on A3.

**2026-12-20, A5 deviations.** Where the landed code or the build differs from the text above:

- Application 28.99, the next after 28.98. The refusal's `details` are `{reason, account_id}`, with `reason` `no_source` or `busy` as for A3. Its schema and the feature constant `HUDDLE_FOLDER_TRUST_FEATURE` are in a new `shared/src/api/huddle/folder-trust.ts`.
- A3's source helper is `sessions/migration/folder-trust-source.ts`, not part of `folder-trust.ts`. It gains a read-only `launchFolderTrust`, which `carryForLaunch` now calls before its write, so Start and Apply refuse before anything is written and carry after their own refusals.
- The Start and Apply check is a new module, `huddle/execution/folder-trust.ts`. A node is checked when it binds an account and a worktree and the account's agent has folder trust hooks. It reads in the shared `source` path, and carries just before Start's launch and before Apply publishes its revision.
- The spawn-time read is `ownFolderTrust`, the capped read of phase 3's M16a, so a config folder Puddle did not create, an unreadable record or one past the cap also fails the run. `HuddleAgentSpawns` gains `accounts` and `paths` dependencies.
- The Start and Apply tests stop at a stub launch and a stub owner Apply, so the file runs on Windows before A19. It is in the Windows gate.

**2026-12-20, A5 review.** Section 3.9 was written for the Scheduled chat node, whose mode is fixed to interactive. The 28.8 Spawn agent template also spawns headless runs, and Claude Code's print mode skips the trust question, so checking those would refuse or carry for nothing. The folder trust hooks gain an optional `asksHeadless`, which Claude's adapter sets to false. A headless spawn of such an agent is not read at spawn time, and Start and Apply skip a node whose `mode` parameter resolves to `headless`. Start's carry now runs inside the launcher, through a new `beforeIntent` step of `HuddleLaunchOptions`, so the launcher's own admission refusals come before it. An agent with folder trust hooks but no capped read is refused at Start and Apply with `huddle_execution_unsupported`, because its spawns could never pass.

**A6. Skip permissions on huddle spawns.** Goal: an unattended run can skip permission questions when the owner allows it, refused at Start and Apply when the owner cannot. Files: `shared/src/api/huddle/contracts.ts` (`permissions` editor), `shared/src/api/agents/puddlang.ts`, `shared/src/runtime/huddle/capabilities.ts`, `daemon/src/huddle/execution/resources.ts` (evaluation with the profile store and `daemon/src/sessions/skip-permissions.ts`), `daemon/src/huddle/operations/spawns/service.ts`, `daemon/src/runtime/huddle/operations/spawns/`, `daemon/src/puddlang/client.ts`, the regenerated authoring kit. Wire: editor enum value, optional `skip_permissions`, error `huddle_skip_unavailable`, one new optional huddle capability (working name `spawnOptions: 1`), one additive application protocol minor. Docs: SPEC huddles, `PROTOCOL.md`, `docs/huddle.md` (parameter editors), CHANGELOG Daemon, acceptance line, both generator checks. Failing first: `daemon/test/huddle/operations/spawns/skip-permissions.test.ts` shows `true` reaches `SessionService.create`, Start and Apply refuse when the adapter, profile gate or account opt-in would refuse, omission keeps today's behaviour, a graph using it is refused on an owner without the capability, and a resumed run chat keeps the stored value. Browser: no. Real Claude: F6. Depends on A0.

**2026-12-21, A6 deviations.** Where the landed code or the build differs from the text above:

- Application 28.100, the next after 28.99. The refusal's `details` are `{reason, account_id}`, with `reason` `adapter`, `profile` or `account`, the first gate that refuses in that order, or `no_account` without an id when the node binds no account. Its schema and the feature constant `HUDDLE_SKIP_PERMISSIONS_FEATURE` are in a new `shared/src/api/huddle/skip-permissions.ts`.
- One more refusal: a standalone puddlang programme refuses `skip_permissions: true` with 400 `skip_permissions_unsupported`, in `daemon/src/puddlang/operations.ts`, since it has no node binding and no Start to check it. `daemon/src/puddlang/client.ts` needed no change, because it forwards the options and takes their type from shared.
- The evaluation is `skipRefusal`, new in `sessions/skip-permissions.ts`. `skipPermitted` now calls it, so the launch, the switch and huddles share one rule. `evaluateSkip` in `sessions/service.ts` is unchanged and still refuses a denied request at creation.
- The private spawn request field is `skipPermissions`, in the request's camel case, and is present only when true. So every other request keeps its intent digest and receipt. The spawn store records the mapping only when the created session's stored choice equals the request.
- More files than the text names: `huddle/execution/bindings.ts` (the editor needs resource resolution), `runtime/huddle/control/revisions.ts` (the editor is a retained binding, `"true"` or `"false"`), `runtime/huddle/triggers/definitions.ts` (the `spawnOptions` gate in `requireHuddleFeatures`, used by launch, Apply and the owner), `huddle/operations/spawns/store.ts`, `daemon.ts` (the spawn service gets the profile store) and the kit's `huddle/authoring/guide.ts`.
- The spawn-time check runs before `create`, so it also comes before the sign-in check, and the run fails before any session row or mapping.
- No web change and no web gate on the minor (section 9). The inspector already shows a boolean parameter as a True and False choice, and A14's form is where the checkbox lands.
- `spawns/service.ts` created the session at `:78-90` at the start, not `:70-82` (2.3).

**A7. Unattended launch environment.** Goal: scheduled runs never open a browser page, including after unattended relaunches. Files: a new migration adding `sessions.unattended`, `daemon/src/agents/adapter.ts` (`unattendedEnv`), `daemon/src/agents/claude-code/index.ts`, `daemon/src/sessions/service.ts` (command env when the flag is set, cleared on owner Resume), the session input path (cleared on first human input), `daemon/src/huddle/operations/spawns/service.ts` (sets it). Wire: none (inferred). Docs: SPEC data model and sessions, CHANGELOG Daemon, acceptance line. Failing first: `daemon/test/sessions/unattended-env.test.ts` shows a huddle spawn's launch command env holds `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0`, an auto-continued and a boot-resumed run chat both carry it, an owner Resume and the first human input clear it durably before the relaunch, an ordinary chat never has it, a fake owner's spawned process sees it, and the hook's names are disjoint from the adapter's `unsetEnv`, prefix entries included. Browser: no. Real Claude: M4 confirms no browser opens on a scheduled publish. Depends on A0.

**2026-12-21, A7 deviations.** Where the landed code or the build differs from the text above:

- Migration 059. No wire change, no protocol minor and no runtime capability, as inferred. The owner test proves the command env reaches the agent.
- The spawn service passes `{ unattended: true }` as a private fifth argument of `SessionService.create`, not a field of the create request, so the wire shape does not change.
- The owner Resume is the route's call, which now passes `byOwner: true`. Boot auto-resume calls the same `resume` without it. The Resume launches without the values and clears the mark at its last step before durable intent, beside the kept continue message, so a refused Resume keeps the mark.
- The session input path is `SessionService.observeInput`, which the gateway calls before it forwards stdin. Only input to the agent terminal that `ownerTyped` counts clears the mark, so terminal replies and typing in an extra shell do not. A prompt answer (`answerPrompt`) clears it too, since it is the owner's input to the chat.
- A switch by hand, a runtime restart and a huddle lifecycle resume keep the mark. The text names only the two ways to clear it.
- The mark follows an exact native switch with the rest of the runtime state (`SessionStore.adoptRuntimeState`).
- The legacy backend does not add the values. A huddle spawn needs an independent owner, and the legacy backend is a migration fixture.
- The disjointness rule is a test over the shipped adapters, not a check at launch.
- `unsetEnv` is at `agents/adapter.ts:773`, not `:595-605` (2.5). The Claude adapter's `env` is at `agents/claude-code/index.ts:210-212`, not `:206-208`. The launch command's `env: {}` was at `sessions/service.ts:2714`, inside `launchAgent` from `:2646`.

**2026-12-21, A7 review fixes.** A review of the landed input path found two things the text above left open:

- Clearing the mark is a database write on the owner's input path. A failed write (a full disk, a closing database) must never drop the keystroke or refuse the prompt answer. `SessionService` now catches it, logs only the error's name and lets the input through. The mark stays and the next input that can write clears it. An owner Resume still fails on a failed clear, since nothing is lost there and it launches attended either way.
- The gateway's `ownerInput` wiring moved from a closure in `daemon.ts` into `sessions/owner-input.ts` (`ownerInputHandler`), so a test drives the daemon's own wiring through `WsGateway`.

**A8. `stop-completed` cleanup.** Goal: a finished run's Claude stops, taken-over or failed runs stay live, and a limited run is left to auto-continue. Files: `shared/src/api/huddle/definitions.ts`, `shared/src/runtime/huddle/capabilities.ts`, `daemon/src/runtime/huddle/state/spawn-cleanup.ts`, `state/ledger.ts`, `execution/scheduler.ts`, `daemon/src/huddle/operations/dispatch/cleanup.ts` (pending limit and attention checks). Wire: enum value, one new optional huddle capability (working name `completedCleanup: 1`), one additive application protocol minor. Docs: SPEC huddles, `PROTOCOL.md`, `docs/huddle.md` (cleanup), CHANGELOG Runtime, acceptance line. Failing first: `daemon/test/huddle/operations/spawns/stop-completed.test.ts` shows success requests an exact stop, failure, timeout and interrupt release, halt releases every execution, a replacement runtime is not stopped, the stop waits for the idle notification claim (bounded at 30 s) so a notification test sees delivery before the stop, and with a fake undecided limit the cleanup skips the stop, records released, and the chat ends up continued on the other account. With a stored second decision for a capacity refusal, the stop goes ahead, the entry stays pending with no withdrawn notice, and at the fake reset the second decision relaunches the exited chat. Browser: no. Real Claude: M4, M9, F4, F8. Depends on A0.

**2026-12-21, A8 deviations.** Where the landed code or the build differs from the text above:

- Migration 060 adds `huddle_runtime_spawns.completed_stop`. The text names no migration. Without it a cleanup stop looks like the owner's stop: the runtime stop request hides the limit, and the stored second decision's check (`RedecisionStore.held`) fails, so the entry would be withdrawn instead of relaunching the chat.
- `db/stores/limit-stops.ts` holds the shared rule. A stop request hides a limit unless the runtime's spawn mapping has `completed_stop`. `held`, `limitShown` and the session's `limit_reached_at` projection use it. `held` and `OwnerActivity` also do not count `runtime_shell_exited` as the owner's use while such a stop is recorded, since the stop ends the chat's extra shells.
- Automatic continue's eligible limits (`COUNTS` in `auto-continue.ts`) also exclude a runtime whose spawn mapping has a stop requested, from the cleanup's own synchronous request, before the runtime stop request exists. A limit that appears after the stop is decided is never switched.
- `Redecisions.fire` returns waiting while such a stop is under way (`RedecisionStore.stopping`): at its start, where the late bound still refuses, and with nothing awaited before each consumption (`redecision.ts:284`, `:359`, `:405`).
- The release is a private owner request, `spawn-cleanup-release` with reply `spawn-released`, and the spawn page marks such operations with optional `policy: "stop-completed"`. Both sit behind `completedCleanup: 1`. The owner accepts the release only for a completed execution under this policy (`spawn-cleanup.ts:79`).
- The host check is `HuddleAgentSpawns.finishCompleted` (`spawns/service.ts:195`) with `spawns/completed.ts`, not code in `dispatch/cleanup.ts`, which only picks it by the policy mark and sends the release. Its stop is the existing `cancel` (`:224`), whose synchronous prefix marks `completed_stop` (`:240`).
- The pending limit check is `AutoContinueStore.cleanupHold` (`auto-continue.ts:119`): an open limit that counts, undecided or with its switch under way, while the profile's automatic continue is on. A taken-over chat is one whose unattended mark (A7) is gone. The attention check is `RuntimeAttentionStore.claimed`.
- The success path is `HuddleLedger.complete` (`ledger.ts:139`), called at `scheduler.ts:177` in place of `executions.finish`, so the completion and the cleanup request share one transaction. `halt` needed no change: it requests cleanup before it interrupts, so under this policy every running execution's agents are released.
- The dispatcher keeps its deadline abort for cleanup tasks. The notification wait does not read the abort signal, only whether the owner connection is current.
- The web inspector still offers two policies. Adding the third to `ExecutionSettings.tsx` with the 28.101 floor is left to a later package. The feature constant `HUDDLE_COMPLETED_CLEANUP_FEATURE` is in `api/huddle/definitions.ts`.

**2026-12-21, A8 review.** Three points the review raised, settled:

- The `COUNTS` exclusion of a spawn mapping's stop request applies to every cleanup policy, `stop-owned` included. This is deliberate: between the mapping's request and the runtime's own stop request, automatic continue could otherwise start a switch on a chat that cleanup has committed to stopping (D25). `stop-completed.test.ts` now covers both policies.
- With automatic continue off, a limited chat of a completed run is stopped. 3.7 says the cleanup leaves the chat "to its limit banner", and the code reads that as the banner, not a live process: with the setting off nothing will ever decide the limit, so keeping the chat live would hold an idle Claude process with no end. The cleanup stop does not hide the limit, so the banner and "Continue on" still show on the exited chat. SPEC, CHANGELOG and `docs/huddle.md` now say "while automatic continue is on".
- The inspector shows a source-set `stop-completed` as a disabled option (`inspector/settings/cleanup-policy.ts`), the way the queue select shows an unavailable value, and its help text follows the selected policy. Offering it as a choice is still left to a later package.

**A9. Quiet dispatcher.** Goal: dispatcher work stays flat as history grows, and ordinary chats do not wake it. Files: `daemon/src/huddle/operations/dispatch/service.ts`, `daemon/src/runtime/huddle/operations/spawns/mailbox.ts` and the ask mailbox, `shared/src/runtime/huddle/capabilities.ts`. Wire: one new optional huddle capability (working name `quietPaging: 1`). Docs: `PROTOCOL.md`, CLAUDE.md (dispatcher lines), acceptance line. Failing first: `daemon/test/huddle/operations/quiet-dispatch.test.ts` shows an owner with 500 settled operations gets no page call on a project change when its observation version is unchanged, an ordinary chat event in the same project causes no owner page call, a new operation causes one scan, on a capable owner scans resume from the last cursor and `spawn-page` returns only unsettled entries, a spawn whose cleanup turns pending after the cursor passed its row is still dispatched, and an owner without the capability keeps today's cursor-0 sweeps. Browser: no. Real Claude: nothing. Depends on A0.

**2026-12-21, A9 deviations.** Where the landed code or the build differs from the text above:

- The package takes application 28.102. The capability is named `quietPaging: 1`, with no dependency on other capabilities. The runtime protocol stays 1.3 and there is no migration.
- Scans do not resume from the last cursor across sweeps. Each sweep still starts at cursor 0, because a ledger row keeps its ordinal when a later write changes it (the upsert in `state/database.ts`). A sweep that resumed past a row would miss its cleanup turning pending later. The quiet page makes a cursor-0 sweep cost the unsettled set, not the history, which keeps the work flat. Within a sweep the cursor resumes across scans and project changes, and the test shows that.
- The lifecycle mailbox (`runtime/huddle/operations/lifecycle/mailbox.ts`), not named above, gets the same quiet page, since the dispatcher pages it in the same sweep.
- Completed asks may still need a host acknowledgement after a lost reply or a restart. So the first sweep after attach, after a maintenance release and after an ask asks for a re-read reads the full ask lane, and later sweeps are quiet.
- A project change wakes an owner when its last sweep left open work, a task is running or its observation version moved since that sweep began. The text named only the observation version.
- The owner-side proof of the real `spawn-page` is a new case in `daemon/test/huddle/operations/spawns/owner.test.ts`, plus two real-ledger cases in `quiet-dispatch.test.ts`. The helper `test/helpers/huddle/spawn-owner.ts` takes an optional edit of the capability set for it.
- Line numbers in 2.3 have moved: in `dispatch/service.ts` the subscription is :66-73 (not :62-68), `schedule` and `scan` are :108-250 (not :108-247) and the cursor reset is :217-238 (not :214-235). `HuddleSpawnMailbox.page` is :119-145 (not :117-143). In `runtime/controller/reconcile.ts` `publish` is :292-298 and the state emit :1044 (not :287-293 and :1038). These are the lines before A9's change.

**2026-12-21, A9 review fixes.** An independent review reported two findings. Both held. A completed ask whose host acknowledgement failed while the daemon stayed connected was left out of every later quiet sweep until a reconnect or a maintenance release. Now the failure marks the next sweep to read the full ask lane and counts as open work, so the next owner or project change retries it. It does not retry at once, since a lasting refusal would then loop. The acceptance record also said a project change woke the second scan of the 80-ask test. The four-pass budget schedules that scan, and the record now says so.

**A10. Reclaim settled huddle history.** Goal: a schedule keeps running indefinitely within fixed storage. Precondition: the owner's recorded decision (open question 14) and the CLAUDE.md change to the migration 48 rule in the same commit. Files: `daemon/src/runtime/huddle/state/` (reclaim and a delete path in `database.ts`), `daemon/src/runtime/huddle/recovery/seed.ts`, `shared/src/runtime/huddle/capabilities.ts`, `daemon/src/huddle/operations/spawns/store.ts`, `daemon/src/huddle/operations/turns/store.ts`, a new migration for tombstones, `daemon/src/huddle/operations/dispatch/cleanup.ts`. Wire: one new optional huddle capability (working name `reclaim: 1`). Docs: CLAUDE.md, SPEC huddles, `PROTOCOL.md`, `docs/huddle.md` (retention), CHANGELOG Runtime, acceptance line. Failing first: `daemon/test/huddle/operations/spawns/reclaim.test.ts` shows 1,100 successful runs on one owner keep admitting, 10,001 spawns across owners keep admitting, a recovered owner seeds under the cap, the ledger stays under a fixed size with 256 KiB replies, a lost reply for a reclaimed operation never creates a second chat, an execution with pending cleanup is never reclaimed, and the newest mapping per placement survives. The existing cap test in `daemon/test/huddle/operations/spawns/store.test.ts:208-221` ("bounds %s retention without evicting consumed spawn identities") keeps passing for unsettled rows. Browser: no. Real Claude: nothing. Depends on A8, A9.

**A11. Latest run read.** Goal: a schedule row finds its latest run in one cheap request. Files: `shared/src/api/huddle/runs.ts`, the route in `daemon/src/http/routes/execution/huddle/execution.ts`, a query in `daemon/src/db/stores/runtimes.ts` joining `huddle_runtime_spawns` to the owner's `runtime_bindings.launch_session_id` and to `sessions`, newest by the run chat's creation time, skipping archived run chats. Wire: new route, one additive application protocol minor. Docs: SPEC routes, `PROTOCOL.md`, CHANGELOG Daemon, acceptance line. Failing first: `daemon/test/huddle/control/runs.test.ts` shows 300 executions across two owners return the latest run's chat in one request with no ledger copy and no owner connection, an archived latest chat is skipped, another profile is refused and a remote lease is refused. Browser: no. Real Claude: nothing. Depends on A0.

**2026-12-21, A11 deviations.** Where the landed code or the build differs from the text above:

- Application 28.103, the next after 28.102. Section 9's baseline of 28.86 was out of date.
- `runtime_bindings.launch_session_id` has no index. So the query starts from the project's chats by `idx_sessions_project` and reaches each spawn mapping and owner binding by a unique key. Its plan has no full scan. No migration and no index are added. It also keeps only chats in the huddle's own project.
- Ties in creation time fall back to insertion order.
- The service method is `HuddleExecutionService.latestRun` in `huddle/execution/service.ts`, not named above. It uses the existing placement scope, so the read also refuses an ordinary chat (400 `not_huddle`) and an expired authority (401), and it answers for a stopped or archived huddle.
- The test's 300 executions are spawn mappings and owner bindings written directly, with owner controls that throw on any use. No owner runs, so the file runs on Windows and is in its gate.
- `shared/test/huddle/quiet-paging.test.ts` asserted the protocol was exactly 28.102. It now asserts 28.102 is supported.

**A12. Scheduled chat template and starter.** Goal: a huddle can be created as a schedule in one request. Files: `shared/src/huddle/templates/agents/scheduled-chat.ts`, `shared/src/huddle/templates/agents.ts`, `shared/src/huddle/templates/graphs/catalogue.ts` and a `scheduled-chat` starter, the create and install enums, the regenerated authoring kit. Wire: enum values, one additive application protocol minor. Docs: SPEC huddles, `PROTOCOL.md`, `docs/huddle.md` (Scheduled chat), CHANGELOG Daemon, acceptance line, both generator checks. Failing first: `shared/test/huddle/scheduled-chat.test.ts` covers the title "Morning brief, Sun 13 Dec" for a `scheduledAt` in Europe/London across a DST change, "Morning brief, Sun 13 Dec 08:00" with title time on, fixed interactive mode, one ask, a handle as the only output and no `turn` emission. `daemon/test/huddle/control/chat-project.test.ts` runs `HuddleService.create`, save and Start for the starter in a fresh chat project with an unborn `main`. Browser: no. Real Claude: nothing. Depends on A6, A8, and M0's result.

Note, 2026-12-22 (peer agents X6). Huddle spawns take a model and effort on application 28.107. The capability is `spawnOptions: 2`, which means A6's skip plus model and effort, and an owner with 1 still runs a graph that only skips. X6 landed before A12, so A12 must add optional `model` and `effort` parameters, with the `model` and `effort` editors, to `puddle.agent.scheduled-chat` and pass them to `puddlang.spawn` as the Spawn agent template does.

**A13. Schedule graph model.** Goal: one pure module reads, writes and describes a schedule. Files: `web/src/features/schedules/schedule-graph.ts`. Wire: none. Docs: acceptance line. Failing first: `web/test/schedules/schedule-graph.test.ts` detects exactly the two-node shape and nothing else, round-trips each cadence, sets the limits in 3.10 with caps of daily occurrences plus 2, sets title time for intervals only, refuses an interval under 1 hour, and describes "every weekday at 08:00 Europe/London on Personal". Browser: no. Real Claude: nothing. Depends on A12.

**A14. Schedule dialogue and creation.** Goal: the owner creates a schedule from one form. Files: `web/src/features/schedules/ScheduleDialog.tsx`, `create-schedule.ts`, the palette command, the availability query, the opt-in `code` in `shared/src/api/huddle/authoring.ts` and `daemon/src/huddle/control/service.ts`. Wire: optional `code` with `include_code=true`, one additive application protocol minor. Docs: SPEC §12 and huddles, `PROTOCOL.md`, CHANGELOG Frontend, acceptance line. Failing first: `web/test/schedules/create-schedule.test.ts` shows the four steps in order, a stop at each failure with the right message and no retry, no request when the dialogue opens, one availability request across three home mounts in one page session, the real reason for a Windows `code`, the Windows wording of the reboot box on a Windows host, and the skip lines for on and off. Browser: yes. The dialogue opens within one frame, fields hold real defaults (account, time zone, skip, reboot), an unavailable host shows the reason in place, and the check counts availability requests. Real Claude: M2. Depends on A13.

**A15. Schedules on the chat project home.** Goal: list, pause, resume, edit and delete schedules. Files: `web/src/features/schedules/ScheduledSection.tsx`, `schedule-queries.ts`, `ChatProjectHome.tsx`. Wire: uses existing routes and A11. Docs: SPEC §12, CHANGELOG Frontend, acceptance line. Failing first: `web/test/schedules/scheduled-section.test.tsx` shows no section without schedules, no timer-driven refetch over 60 fake seconds, refetch on status events, the next run as "Mon 14 Dec, 08:00" with no relative words, the latest run from the runs read with "Waiting for you" from the cached session status, actions reachable on focus and from the context menu, Pause confirming when a run is going, Resume sending Start then auto-start, Edit sending PUT then Apply only when armed, and Delete sending Stop then archive. Browser: yes. Zero requests while idle for 30 s, and the row actions work by keyboard. Real Claude: M6, M7. Depends on A11, A14.

**A16. Documentation pass.** Goal: what the packages leave across files is consistent. Files: `docs/huddle.md` (macOS same-boot recovery is no longer reboot-only, stale at `:642` and `:655`), CLAUDE.md repo map lines for `web/src/features/artifacts/` and `web/src/features/schedules/`, the acceptance doc summary. Wire: none. Docs: as listed. Failing first: the lint and token checks already run. Browser: no. Real Claude: nothing. Depends on A1 to A15.

**A17. Windows huddle owner discovery.** Goal: size the Windows owner work before building it. Files: `docs/acceptance/windows-native.md`, test runs only, with the platform injected as the tests already do. Steps: run `daemon/test/huddle/{owner,lifecycle,recovery,operations,workers}` on Windows, record each failure class, then size and split A18 to A21, adding packages where the failures call for them. Wire: none. Docs: acceptance doc. Failing first: the recorded failures are the result. Browser: no. Real Claude: nothing. Depends on nothing.

**A18. Huddle owner pipe proof on Windows.** Goal: a huddle owner proves itself on its pipe before the daemon sends a secret. Files: `daemon/src/runtime/huddle/transport/client.ts`, the owner's transport server, reusing `daemon/src/runtime/transport/launch-authority.ts`. Wire: possibly one additive runtime protocol minor, settled here. Docs: `PROTOCOL.md` if the runtime changes, `docs/windows.md`, `docs/acceptance/windows-native.md`, CHANGELOG Runtime. Failing first: `daemon/test/huddle/owner/windows-pipe-proof.test.ts` shows the client refuses an owner that does not answer the challenge, accepts a proven one and never writes before proof. Browser: no. Real Claude: nothing. Depends on A17.

**A19. Lift the Windows huddle refusal.** Goal: huddles launch on Windows through the Windows supervisor. Files: `daemon/src/runtime/lifecycle/launcher.ts`, `daemon/test/runtime/lifecycle/windows-huddles.test.ts`. Wire: none. Docs: `docs/windows.md`, `docs/acceptance/windows-native.md`, CHANGELOG Daemon. Failing first: the existing refusal test is inverted. Availability is true with a capable release, a launch goes through the supervisor, and an owner without proof support is still refused. Browser: no. Real Claude: M2 on Windows. Depends on A18.

**A20. Worker termination on Windows.** Goal: stopping a huddle ends its workers and their children. Files: `daemon/src/runtime/huddle/workers/process.ts`. Wire: none. Docs: `docs/acceptance/windows-native.md`, CHANGELOG Runtime. Failing first: `daemon/test/huddle/workers/windows-termination.test.ts` shows a worker with a child process is gone after Stop, with positive exit evidence before claims are released. Browser: no. Real Claude: nothing. Depends on A19.

**A21. Restart, logoff and Fast Startup recovery on Windows.** Goal: armed schedules come back after any Windows shutdown or logoff. Files: `daemon/src/runtime/huddle/recovery/startup.ts`, `shared/src/node/installation/boot.ts`, the Windows supervisor's records. It first answers `docs/roadmap/windows-native.md` open question 4, for example by binding the owner to the supervisor's lifetime and logon session and accepting positive end evidence from a supervisor that restarted. Wire: none expected. Docs: the roadmap's answer, `docs/windows.md`, `docs/acceptance/windows-native.md`, CHANGELOG Runtime, and removal of the form's Windows wording in 3.11. Failing first: `daemon/test/huddle/recovery/windows.test.ts` restores an opted-in armed owner after a changed registry boot id, after a Fast Startup shutdown (same boot id, supervisor restarted with positive end evidence) and after a logoff, skips a same-boot owner that is still live, and keeps the row stopped with its reason when the evidence is unknown. Browser: no. Real Claude: M8. Depends on A19.

**A22. Windows gate for the huddle suites schedules use.** Goal: CI runs the owner, lifecycle, recovery, operations and workers suites on Windows. Files: `daemon/test/windows-gate.txt` and the suites' platform guards. Wire: none. Docs: `docs/acceptance/windows-native.md`. Failing first: those suites, which are not yet in the gate, run on the Windows job and fail before A18 to A21. The calendar, intervals and schedules suites are already in the gate. Browser: no. Real Claude: nothing. Depends on A18 to A21.

**2026-12-20, A17 result.** The five suites ran on Windows 11 with Node 24.14.1 at `33db7ef4`: 31 files, 25 failed, 5 passed and 1 skipped, 82 tests passed, 76 failed and 1 skipped. The record, with errors, reruns and line numbers, is "Huddle owner discovery (A17, 2026-12-20)" in `docs/acceptance/windows-native.md`. The failures fall into six classes: (1) the client refuses every owner connection, 13 files and 49 tests (`runtime/huddle/transport/client.ts:82-88`), (2) the launcher refuses launch and recovery, 2 files and 5 tests (`runtime/lifecycle/launcher.ts:246-252`), (3) the owner does not see a worker end in time: the archive smoke check gets the `finished` frame but no exit, and two tests never get their `failed` frame, 3 files and 7 tests, cause not established (`runtime/huddle/workers/runner.ts:164`), (4) release metadata reading follows a symlink because Node on Windows defines no `O_NOFOLLOW`, 1 file and 1 test (`host/releases/files.ts:5`), (5) tests that build POSIX paths, 3 files and 3 tests, and (6) the spawn service fixture launches through the `launchd` kind, which needs a numeric host user, 3 files and 11 tests, cause inferred. No failure reached a worker tree stop or any Windows recovery, so A20's termination and A21 have no failing test yet. Sizing and order:

- A20a first (new, split from A20). It clears class 3. `workers/capture`, `workers/process` and `workers/imports` should pass. Small to medium: `runtime/huddle/workers/runner.ts`, perhaps `process.ts`, and a Windows test, with a probe first because the cause is not known.
- A23 (new) and A24 (new) next, in either order. Neither depends on the others.
- A18 then clears class 1, because the client refusal goes once the owner proves its pipe. The 13 files of class 1 should pass once A20a has also landed, since several run scripts. Medium: `runtime/huddle/transport/client.ts`, the owner's transport server and a new test, reusing `runtime/transport/launch-authority.ts`, with a possible runtime protocol minor.
- A19 then clears class 2's refusal. Small: `runtime/lifecycle/launcher.ts` and its test. `lifecycle/launch` and `recovery/reboot` launch through the `launchd` kind (`test/helpers/huddle/launch.ts:114`), so they need A24 too. `recovery/reboot` may also need A21's Windows boot evidence. That is not known.
- A20b is A20 as written: tree termination with positive exit evidence. Medium. Nothing in A17 measured it. After A19.
- A21 as written. Large. Unchanged by A17.

**A20a. Huddle worker exit on Windows.** Goal: a worker that has written its `finished` or `failed` frame exits, and the owner observes the exit within the worker's deadline. It also covers a `failed` frame sent after an owner request, which two `workers/process` tests never receive on Windows today. Files: `daemon/src/runtime/huddle/workers/runner.ts` (`finish`), perhaps `workers/process.ts`. Wire: none. Docs: `docs/acceptance/windows-native.md`, CHANGELOG Runtime. Failing first: `workers/capture.test.ts`, `workers/process.test.ts` and `workers/imports.test.ts`, which fail on Windows today with "Huddle worker deadline exceeded" and the archive smoke check's late exit. Browser: no. Real Claude: nothing. Depends on A17. A20 becomes A20b: worker tree termination with positive exit evidence, depending on A19.

**A23. Release metadata does not follow links on Windows.** Goal: a symlinked or junctioned metadata file in a selected release is refused on Windows as on POSIX. Files: `daemon/src/host/releases/files.ts` (`readReleaseText`, which has 6 call sites in 5 files). Wire: none. Docs: `docs/acceptance/windows-native.md`, CHANGELOG Daemon. Failing first: the `symlink` case of `owner/release.test.ts`, which passes the link today, plus a Windows case for an ordinary runtime release read. Browser: no. Real Claude: nothing. Depends on A17. Small.

**A24. Windows forms of the POSIX-only huddle tests.** Goal: the huddle suites test Windows behaviour instead of failing on POSIX assumptions. Files: `daemon/test/helpers/huddle/spawn-service.ts` and `helpers/huddle/launch.ts` (a Windows supervision seam in place of the `launchd` kind, as `windows-daemon.test.ts` does), `recovery/containment.test.ts` (a POSIX home under its injected `linux`), and the literal paths in `operations/spawns/mailbox.test.ts` and `operations/turn-store.test.ts`. Wire: none. Docs: `docs/acceptance/windows-native.md`. Failing first: `recovery/containment`, `operations/spawns/mailbox`, `operations/turn-store` and the three spawn service files (`operations/spawns/service`, `operations/lifecycle/service` and `operations/spawns/worker-roundtrip`), as recorded by A17. `lifecycle/launch` and `recovery/reboot` also use the changed launch helper, but they still meet the class 2 refusal until A19. Browser: no. Real Claude: nothing. Depends on A17. Medium: test code only, but the fixture change touches every spawn service test, and whether those 11 tests then pass is not known. By the code the fixture starts no huddle owner, so they should not wait on A18 or A19, but that was not run.

A22 adds files to the gate as they pass, not at the end. Now: `recovery/automatic`, `operations/agent-turns`, `operations/mailbox`, `operations/spawns/cleanup` and `operations/spawns/store`, which passed once in A17 and should be run three times first. After A20a: the three `workers` files. After A23: `owner/release`. After A24: `recovery/containment`, `operations/spawns/mailbox` and `operations/turn-store`. After A18 with A20a: `owner/process` and the 12 operations files of class 1. After A19 with A24: `lifecycle/launch`. After A24 alone, by the code: `operations/spawns/service` and `operations/lifecycle/service`. After A24 and A20a: `operations/spawns/worker-roundtrip`, which also runs a real node worker. After A19 with A24, and A21 if it needs Windows boot evidence: `recovery/reboot`. `recovery/darwin` stays out, since it runs only on macOS.

## 11. Manual acceptance script

Use the safe set-up from phase 1 (`docs/acceptance/account-switching.md`, P18): a plain terminal with no agent variables, a throwaway Puddle home and the owner's own logins. Logging in is the owner's job. Record each result in `docs/acceptance/artifacts-and-schedules.md`.

- **M0. Idle owner cost on Linux, before A12.** Arm one schedule with nothing due for 10 minutes on a Linux host or CI runner through the isolated harness. Record the owner's CPU time, resident memory and memory grant. D6 stands only if these are small. No Claude login is needed, because nothing spawns.
- **M1. Versions.** Record the Claude Code version on both accounts, the Puddle commit and the host OS.
- **M2. Create.** Create a chat project and answer the trust question on account A. Schedule a run about 3 minutes ahead with a prompt that writes `artifacts/note.html` and publishes it. Check the form opened at once and the row shows the next run time.
- **M3. The run.** At the time, check a new chat titled with the name and date appears in the chat list, its transcript shows the artifact card, INDEX.md has a new row at the end, and the panel shows it after the turn ends.
- **M4. Finished run.** Check no browser page opened on the host. Check the chat's Claude process stopped after the reply and the idle notification arrived. Open the chat, press Resume, continue the conversation and check it carries on from the reply, with the skip setting the schedule chose.
- **M5. Republish.** From the panel, republish on account B. Check a new chat opens, Claude publishes without a permission prompt, the row shows a new link with the old one under Earlier links, and the account label names B.
- **M5b. Update in place.** From the panel, choose account A for an artifact A published. Check the action reads Update in place, Claude reads the live page first, and the link does not change.
- **M6. Pause and resume.** Pause and check no owner process remains. Resume and check the next run time returns.
- **M7. Edit.** Change the time to 2 minutes ahead and save. Check the run happens at the new time.
- **M8. Restart.** The owner restarts the host with a run due during the downtime. After logon, check the schedule is armed again and one run happened for the missed time. On Windows before A21, also check the form's wording. On Windows after A21, repeat for a Shut down with Fast Startup on and for a sign-out.
- **M9. Limit (optional).** With auto-continue on and account A limited, check the run's chat moves to B and finishes, and was not stopped first.
- **M10. Delete.** Delete the schedule and check no owner process remains and the run chats remain.
- **M11. Cost.** With one armed schedule and nothing due for 10 minutes, record the owner's CPU time and working set on Windows.

## 12. Facts to confirm on real Claude

- **F1.** A first message given by Puddle as the launch prompt counts as typed, so publishing needs no permission prompt. The docs say this holds for a prompt the user types (2.1).
- **F2.** Links use `https://claude.ai/code/artifact/<uuid>` on both accounts.
- **F3.** Account B cannot update A's artifact, and republishing from the local file gives a new link.
- **F4.** What the interactive ask observes when a turn ends at a usage limit (Stop or StopFailure), and so whether the execution succeeds or fails.
- **F5.** The trust dialog appears for an untrusted account and does not appear after a carry.
- **F6.** A Write to `artifacts/` prompts in default mode, and skip removes the prompt.
- **F7.** The interactive ask works on Windows through the node hook dispatcher.
- **F8.** Resume after a Puddle stop restores the chat on the same account and on the other one.
- **F9.** An idle huddle owner's memory and CPU on Windows, and whether focus reports from a terminal view count as human input.
- **F10.** A Windows owner's timer fires promptly after the laptop wakes from sleep.
- **F11.** A prompt submitted into the terminal by the huddle ask publishes without a permission prompt, in default mode and with skip on. It is not a session-scoped scheduled task in Claude Code's sense, which would ask first (2.1).
- **F12.** Whether the Windows registry `BootId` changes across a Fast Startup shutdown, and that it does not change across a sign-out.
- **F13.** Account B cannot read A's private artifact by its URL, which D22 relies on.

## 13. Open questions for the owner

1. Should finished runs stop their Claude (this design), or should the newest run stay live?
2. Skip permission questions, or narrow allow rules written into the project's `.claude/settings.json`? Allow rules would apply to every chat in that folder, and you may edit that file yourself.
3. Is carrying folder trust automatically right for scheduled runs, as for account switching?
4. Do you want a separate notification when a run fails, beyond the chat's own?
5. Should schedules and the panel's row actions also work in code projects?
6. Should every chat be told its account label, so INDEX.md rows always match?
7. Do you want one-off schedules, which need a self-stop?
8. On Windows, wait for the huddle owner work, or build a simpler daemon scheduler first? And is restart-only recovery after an owner crash acceptable?
9. Is a 1 hour minimum interval right?
10. Should ordinary chats also stop opening the browser after a publish?
11. Should a run missed while the computer was off be skipped when it is very late, for example a morning prompt at night?
12. Should republish convert a row whose local file is not HTML or Markdown (`.jsx`, `.svg` and others) into a new HTML file and row, so it gains a publishable local source? Phase 3's continue already writes that HTML page for recovered artifacts. This covers the rows left over: those where that step failed, and those written by hand or by other chats.
13. Each run is its own chat, so an hourly schedule adds 24 chats a day. Should run chats group under their schedule, or old runs archive themselves?
14. May Puddle reclaim settled huddle history (A10)? It relaxes an upstream rule. Without it a schedule stops after about 1,000 runs on one owner, and all huddle spawns on the host stop at 10,000.
15. Should the phone show the artifacts panel in its Files view?
16. Should the panel also list the Claude Docs and Sheets copies the standing rules keep in `docs/`?

**Owner answers (2026-12-13).** Question 8: port huddles to Windows (D16), starting with the A17 discovery package. The owner chose this over a daemon scheduler knowing it is large and that each armed schedule keeps one sleeping owner process. The other questions proceed on their defaults until the owner says otherwise.

## Review notes

An engineering review of the first draft was taken in full. These notes keep the parts that still explain a choice.

- A10 needs a new migration, but not to delete rows. No table references `huddle_runtime_spawns` (`daemon/src/db/migrations/048-huddle-runtime-spawns.ts:6-17`, `migration048`), so rows can be deleted with no schema change. The migration holds the tombstones that stop a lost reply authorising a second creation (`store.ts:114-116`, `HuddleSpawnStore.bind`).
- A Windows schedule cannot simply be started again after a logoff. Start refuses while the unresolved owner exists (`launch.ts:97-101`, `launchHuddleOwner`). So 3.11 says it stays stopped until a full restart, and the form says so.
- Phase 3's continue writes an HTML page beside each recovered artifact of another type and points its row there. Converting a row still left on another type, because that step failed or the index was written another way, is not built here. It is a new behaviour for the owner to choose, so it is open question 12, and the panel shows the reason instead.
- The publisher chat (Save the live page first) never saves the live page over the local file without asking. After a cross-account republish the local file may hold edits the live page lacks.
- Section 2.1 cites the artifacts documentation directly rather than marking its claims unverified, because the page was re-read on 2026-12-13 and states each claim. F11 covers the case the page leaves open: a prompt that the huddle ask writes into the terminal rather than one the user types.
