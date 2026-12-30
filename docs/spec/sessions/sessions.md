# Session state and native conversations

[Back to SPEC](../../../SPEC.md)

```mermaid
stateDiagram-v2
    [*] --> starting
    starting --> running : first output
    starting --> waiting_input : early hook
    running --> waiting_input : prompt
    waiting_input --> running : work resumes
    running --> exited : process ended
    waiting_input --> exited : process ended
    running --> interrupted : owner lost
    waiting_input --> interrupted : owner lost
    interrupted --> running : resume
    exited --> running : resume
    exited --> archived : archive
    archived --> exited : unarchive
```

- `starting` follows [worktree selection](worktrees.md) and covers runtime launch (base resolves to `origin/<base>` when it exists, so sessions never branch off a stale local base). Environment setup then happens **inside the agent session** via onboarding (below), guided by the repo's `onboarding_notes`.
- `starting → running` when the agent's PTY produces first output.
- `running ⇄ waiting_input` has two drivers, hook signals first, regexes as the fallback:
  - **Hook signals (authoritative).** At every agent spawn the runtime owner injects `PUDDLE_AGENT_SIGNAL_URL` + `PUDDLE_AGENT_SIGNAL_NONCE` (a per-runtime secret) into the PTY env; agent hook processes inherit that env and report `POST /agent-signal {nonce, state}` — a nonce-gated endpoint deliberately outside `/api` (the hook has no bearer token; the nonce dies with the runtime). The adapter installs the hooks: for claude-code, `Stop` / `Notification(permission_prompt)` / `Notification(idle_prompt`) → `waiting_input`, and `UserPromptSubmit` / `PreToolUse` → `working` (PreToolUse covers resume-after-approval, which fires no UserPromptSubmit) — written additively into the account config dir's `settings.json` beside a tiny helper, inert outside puddle (status behaviour verified against Claude Code 2.1.219; lifecycle payloads against 2.1.238). A hook signal is accepted even while the row is still `starting`: the first `Stop` can beat Claude's first visible TUI draw. After a session's FIRST status signal, hooks own its status and the regex detector is muted — idle TUI redraws (e.g. a resize on tab open) would otherwise misread as activity with no hook event to restore `waiting_input`.
  - **Regex fallback.** Until a signal arrives (agents without hooks, older CLIs), the adapter's `statusPatterns` are matched against the output stream as before (debounced; `waiting_input` only after ~2 s of quiet following a match).
- Daemon boot first discovers and authenticates independent owners, adopts their retained state and protects unresolved ownership from duplicate launches. Confirmed ended owners and legacy daemon-owned `{starting, running, waiting_input}` rows without a live PTY reconcile to `interrupted`; configured auto-resume governs replacement launches. Reconcile also sweeps the filesystem: a worktree directory with no session row is flagged in the UI (never auto-deleted); a session whose worktree is missing is badged "worktree missing" and cannot resume; a live process can still be stopped, and the placement can be archived.
- **Stale-running (advisory, computed on read like `worktree_missing`).** A `running` agent session whose adapter-reported activity (`adapter.sessionActivityAt` — for claude-code, the transcript's mtime via a cached stat) is over an hour old is flagged `stale_running` on the session shape: the TUI may be redrawing, but the agent has recorded no work — probably a wedged process. The UI fades the session's status indicator (dot or glyph) with a "possibly stalled" hint. Advisory only: a very long tool call looks identical, so the daemon **never** kills, downgrades, or otherwise interrupts a session because of it (decision 2026-07-28).
- `exited` / `interrupted` → `running` via resume (adapter `resumeArgs`, same worktree, same config dir). On resume after `interrupted`, the daemon injects a first message — the profile's **restart launch text** (`profileSettings.restartTemplate`; absent → the built-in default _"This session was interrupted (daemon or machine restart). Processes you started are gone; re-verify your environment before continuing."_, empty string → no note), editable in Settings → Sessions (§4 Launch text).
- `archived` ⇄ `exited`: any non-archived session can be archived in one gesture — a live one (`starting`/`running`/`waiting_input`) is killed by the daemon as part of it — and **archiving is a reversible placement hide, not a teardown**. It changes nothing on disk and archives only that placement; duplicate placements of the native conversation remain exited. Catalogue polling never unarchives it. An exact native `/resume` into that placement does: native intent clears `archived`, adopts the live runtime state, and focuses it. **Unarchive** (`POST /api/sessions/:id/unarchive`, → `exited`) brings it back manually: if the worktree is still on disk the session resumes with its history intact; if it was pruned, or its branch was moved or deleted, the session returns visible for its terminal/conversation history only, with resume disabled through the read-time `worktree_missing` flag. Because nothing is destroyed there is no confirmation and no `force`/`delete_branch`; disk and branch cleanup remain explicit Worktrees actions. Archiving a **project** archives all its sessions and refuses while any is `running`/`waiting_input` unless forced.
- Auto-resume on boot is on by default and controlled by Settings → Host (`config.json: autoResume`). Existing live owners are adopted after daemon-only restarts. During SIGTERM a supporting session runtime records its exact active segment before stopping the main terminal. Under retirement claims, the controller commits complete retained evidence, including an observed live main terminal lost across a verified reboot or a recorded signal-induced clean exit. Migration 056 retains shutdown observations reconciled before reboot. A different verified kernel boot identity is required to consume them and resume via the ordinary placement path. Explicit stops, normal exits, archived or superseded placements, and incomplete observations do not qualify. Resume admission is consumed once before launching and a failed attempt remains available for manual resume. A real macOS reboot remains a manual acceptance check.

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
ID. Unknown or oversized records are retained conservatively. OpenCode's persisted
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

Adapters report exact top-level `SessionStart`/`SessionEnd` transitions through the nonce route. `/clear`, `/resume`, and `/fork` may switch placement; startup binds initial identity and `/compact` remains the same conversation. Reviews, ephemeral Codex threads, OpenCode children with `parentID`, and other child/subagent sessions are excluded. On a switch the daemon resolves or creates the target conversation placement in the **current project and current canonical worktree**, even when native metadata records another cwd. It preserves the target placement's Puddle title, clears `archived`, adopts the runtime's account, environment, permission and sync state, and transfers branch ownership. It then quiesces output, closes the old log/screen segment, marks the old placement `exited`, rebinds agent and shell PTYs to the target, starts the target segment, and forces a full TUI redraw. In managed Codex sessions with confirmed native handoff, foreground `/fork`, `/new` and `/clear` keep the source runtime, writer, terminal segment, shells, environment and branch ownership. The source app-server creates and releases the destination. Forks inherit history and record the source as parent. Fresh chats have empty model context and no parent. The adapter saves empty managed roots through Codex before they need to resume. The display client reattaches to the source in the same PTY, and the daemon opens the exact child in its own placement and runtime. Attached and temporary Codex side chats stay inside the native UI. Other native creations that switch the foreground conversation retain both conversations: after confirmed placement adoption, the service records one exact source-resume intent and resumes the saved original in an independent runtime through the ordinary admission path, without an injected prompt. It rechecks the original identity and status before dispatch; uncertainty never retries a launch, and a failure leaves the new conversation intact with an explicit notice for the original. Native creations observed during initial owner adoption follow the same path after server composition. Ordinary `/resume` retains switch semantics. Durable events and `session-switched` tell every viewer what happened; only a viewer focused on the source follows automatically. Native creation pins both source and target terminal tabs so preview replacement cannot discard either; only the new conversation becomes focused.

If runtime A switches to conversation B while B already has a live runtime, A is stopped as an expected exit and B is focused instead. A remains visible and exited. When B's placement is in another project, the focused viewer navigates there and uses that project's layout, opening B as a preview only if absent. A REST resume of an already-live conversation returns `409 conversation_live` with structured `existing_session_id` and `existing_project_id`, allowing the same focus behaviour.

Launch is capability-checked. Claude Code and Gemini use additive native hooks; OpenCode installs a Puddle-managed top-level lifecycle plugin; Codex uses a runtime-owned loopback WebSocket proxy between `codex --remote` and `codex app-server`, with the app-server process tree included in port ownership and its bridge ports hidden. Both the remote TUI (`-C`) and app-server process are rooted in the placement's worktree — remote mode delegates workspace creation to the sidecar, so letting that process inherit the owner's home directory silently turns Codex's workspace/footer into `~` and removes its Git branch context even though the PTY itself was spawned correctly. If an adapter's exact channel cannot start, the runtime owner uses its normal direct launch, records `native_sync: 'fallback'`, and adds one restrained terminal warning that in-agent switches will not synchronise. Catalogue discovery continues but never guesses that a runtime changed identity.
