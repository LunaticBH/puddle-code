# Acceptance — Phase 7: codex, opencode, gemini-cli and antigravity adapters

Manual verification CI cannot do. Everything here needs a **logged-in account**
for the agent under test, which is exactly why it is not a unit test.

Run the daemon from a **plain shell**, never from inside a coding-agent session
— see the `CLAUDECODE` warning in `CLAUDE.md`.

```
pnpm build && pnpm build:tarball
node packages/cli/dist/index.js launch --foreground --tarball dist-release/puddled-v*.tar.gz
```

## 0. What is already verified (do not redo)

Pinned in each adapter's header comment: Claude Code lifecycle payloads
**2.1.238**, codex-cli flags/storage/app-server **0.147.0**, opencode
**1.18.10**, and @google/gemini-cli **0.53.1**. Codex's live idle status was
verified against 0.146.0 and remains a pinned regression. The items below need
real logged-in agents and remain manual even though their storage and lifecycle
parsers have fixtures.

Codex 0.166+ also has an opt-in offline native regression:
`PUDDLE_NATIVE_CODEX_TEST=1 pnpm exec vitest run packages/daemon/test/agents/codex/native-switch.test.ts`.
It uses synthetic history and checks simultaneous ownership after fork/new; it
makes no model requests. Paid-turn and full TUI acceptance remain separate.
OpenCode 2.2.5+ has an opt-in native TUI/runtime regression:
`PUDDLE_NATIVE_OPENCODE_BINARY=/absolute/path/to/opencode pnpm exec vitest run packages/daemon/test/agents/opencode/native-switch.test.ts`.
It uses an isolated account and a loopback synthetic model server to verify new,
forked and resumed conversations in independent owners, exact automated replies
and native catalogue ancestry. No paid provider is contacted. The V1 server
loader and V2 TUI entry remain separate; `session.viewed` is never selection
evidence. Installed-profile and busy-fork acceptance below remain separate.

Gemini CLI **0.73.0** (K22, 2026-12-12) was read in its bundle with grep and
sed, not run, and the adapter follows what was read: chats named
`session-<ISO minute>-<first 8 of the id>.jsonl` with the full id in the first
record, Gemini's own rule for which chats hold resumable content, `--resume`
matching a full UUID among the chats it lists, `--session-id` refusing an id a
chat file already holds, the LoadingIndicator and composer strings, the login
error strings, `GEMINI_FORCE_FILE_STORAGE` keeping an API key in the account, the
`GEMINI_CLI_TRUST_WORKSPACE` switch and the package entry `bundle/gemini.js`.
One run on 2026-12-12 saw Google accept a personal sign-in and then refuse the
client ("no longer supported for Gemini Code Assist for individuals"). No
signed-in 0.73.0 session has run in Puddle, so sections 1 to 3 below still need
a live run with an API key, a Code Assist licence or Vertex AI.

Antigravity CLI **1.5.30** (K23, 2026-12-13) was run on Windows only as
`--version` (prints `1.5.30`), `--help`, `login --help` and `login --status`
(exit 1, "not signed in"), each against an empty scratch home with auto-update
off. Everything else in its adapter was read in Google's docs and changelog, the
docs bundled in the binary and its strings. Nobody has signed in through Puddle,
no Antigravity session has run in it and none of its screen text has been seen.
The one-account rule follows the research (the sign-in is said to live in the
OS credential store, shared with the Antigravity app) and needs the live check
in section 2.

Antigravity's lifecycle hooks (K24, 2026-12-13) were read in the `hooks.md`
bundled in 1.5.30, and `--help` was run again against an empty scratch home.
Read in the docs: the global customisation root `~/.gemini/config/hooks.json`,
the hook file shape, the event names, the payload fields (`conversationId`,
`workspacePaths`, `hookEventName`, `cwd`), `cmd /c` on Windows and `sh -c`
elsewhere, and failing open on a non-zero exit, a timeout or invalid output. The
tests run a fake `agy` that sends payloads shaped like the docs' example through
the installed command. **No live hook payload has been seen**, and no signed-in
session has run, so the hook checks in section 2 are still open. Its headless
turns were read in Google's public headless docs (`-p`, `--output-format
stream-json`, the `init`, `step_update` and `result` events, the statuses and
the exit codes) and tested with records shaped like the docs' examples. No
headless turn has run. They cannot be reached in Puddle until Antigravity gets
puddlang control, which needs that live run first.

Claude 2.1.318 background forks have an opt-in native regression:
`PUDDLE_NATIVE_CLAUDE_BINARY=/absolute/path/to/claude pnpm exec vitest run packages/daemon/test/agents/claude-code/native-jobs.test.ts`.
It uses synthetic saved history and a loopback model server. It verifies separate
composers, recovery with the same worker processes, copy-specific `/clear`, an
independent resume of the cleared original, exact turn completion and stopping
only the copy. It does not modify installed profiles or contact a paid provider.

## 1. Status regexes — OpenCode and Gemini CLI remain

Codex, OpenCode, and Gemini still use `statusPatterns` for working/waiting
status even though they now have native lifecycle channels. Wrong regexes leave
sessions stuck on `starting` or permanently `running`.

For OpenCode and Gemini CLI:

1. Create a session and send a prompt that takes a while (e.g. "read every file
   in packages/daemon/src and summarise the architecture").
2. While the agent works, the sidebar must show **running**.
3. When it finishes and waits for input, it must flip to **waiting_input**
   within the quiet-debounce window (~2 s).
4. Send a second prompt: it must go back to **running**.

Codex completed this check on 2026-08-03. Re-run it when upgrading Codex or if
its TUI changes; the table below records the observed 0.146.0 signature.

If a state never appears, capture the real TUI output and correct the adapter's
`statusPatterns`:

```
node packages/daemon/scripts/... # or the scratch pty probe:
# spawn the agent under node-pty, strip ANSI, and read the footer lines verbatim
```

The current patterns and where they came from:

| adapter | waitingInput | busy | source |
| --- | --- | --- | --- |
| codex | `/›[^\r\n]{0,1000}\s·\s/` | `/to interrupt/i` | observed in a live 0.146.0 PTY on 2026-08-03 |
| opencode | `/esc\s+interrupt/i`, `/^\s*>\s*$/m` | `/working/i`, `/thinking/i` | guessed — **most likely to be wrong** |
| antigravity | none | none | no screen text seen (K23). From 1.5.30 with Puddle's hook in place, `PreInvocation` and `Stop` give working and waiting (K24, read in the docs). Without the hook a session shows running while output flows and never waiting. Needs a signed-in PTY: the signed-out, idle, busy, approval and first-run (colour scheme, rendering mode, workspace trust) screens |
| gemini-cli | the confirmation tip `Waiting for user confirmation...`, the dialog titles `Do you trust the files in this folder?`, `How would you like to authenticate for this project?` and `Enter Gemini API Key`, and the composer placeholders (`Type your message or @path/to/file`, `Type your shell command`, the two vim-mode hints) | `/\(esc to cancel, \d[\d.hms ]*\)/`, drawn only while the model responds | read in the 0.73.0 bundle (K22), not yet seen in a signed-in PTY. The composer stays drawn while Gemini responds, so the rendered screen decides busy first |

## 2. Config-dir isolation (SPEC §2 — a hard requirement)

Puddle must never write into a config dir it did not create. Before creating an
account, record the agent's real dir; afterwards it must be **byte-identical**.

```
# codex
ls -la ~/.codex | md5           # before and after
# opencode
ls -la ~/.local/share/opencode ~/.config/opencode | md5
# gemini-cli and antigravity
ls -la ~/.gemini | md5
# antigravity also
ls -la ~/.agents | md5
```

Then confirm the puddle-owned dir is the one that filled up:

```
find ~/.puddle/profiles/<pid>/accounts/codex/<label>      -maxdepth 2 | head
find ~/.puddle/profiles/<pid>/accounts/opencode/<label>   -maxdepth 3 | head
find ~/.puddle/profiles/<pid>/accounts/gemini-cli/<label> -maxdepth 3 | head
find ~/.puddle/profiles/<pid>/accounts/antigravity/<label> -maxdepth 4 | head
```

Expect `sessions/` under the codex account, `data/opencode/auth.json` under the
opencode account, `.gemini/` under the gemini account, and `home/.gemini/`
under the antigravity account.

**antigravity specifically (1.5.30, K23):** sign in through Settings, Accounts.
Nothing may open on the host: the login terminal prints an address, open it
yourself and paste the code into the terminal. The dialog must close by itself
once `agy login --status` says signed in. Then check the one-sign-in rule the
research predicts: after signing in, `cmdkey /list` on Windows (target names
only, never secrets) or the keyring's item list elsewhere should show one
Antigravity entry for the computer user, and signing out in the Antigravity app
should make Puddle's next check say not signed in. A second Antigravity account,
in this profile or another, must be refused with the one-sign-in message. Start
a session: its first launch should show Antigravity's first-run questions, the
agent's own git commands must still use your identity (`git config user.name`
inside the agent's shell), `GEMINI_API_KEY` in the daemon's environment must not
reach it, and the session must get its conversation ref while it runs: within
10 seconds of a launch with a prompt, or within 30 seconds of the first line you
type into one without (check `agent_session_ref` in the session list or the
`session_ref_captured` event). Resume must then reopen it with `--conversation`.
Start a second session in the same worktree while the first has no ref: neither
may take the conversation, and Resume says another session could own it until
one of them is archived. Run one with a subagent too: two new conversations
appear, so the ref stays unset rather than guessed.
On a Linux host without a keyring service, note where the file fallback keeps
the sign-in. On a Linux or macOS desktop, lock the keyring and restart the
daemon, then open Settings, Accounts: no keyring prompt may appear, and the
account keeps its flag. A launch may ask the keyring, since you started it.

**antigravity hooks (1.5.30, K24):** after the account is made,
`<account>/home/.gemini/config/hooks.json` must hold the `puddle-lifecycle`
hook, and the project's `.agents/` and the real `~/.gemini` must be unchanged.
Start a session: it must report `native_sync: full`, take its conversation ref
from `SessionStart` as soon as the agent starts, show running while the model
works and waiting once it stops. Check the ref names the conversation
`agy conversations list` shows. Note whether `SessionStart` fires at the launch
or only at the first prompt. If no hook fires at all, the ref must still arrive
within about ten seconds of the launch, or within 30 seconds of the first
prompt, from the snapshot capture (K24 review). Run `/clear`, or resume another conversation
inside the agent: the session must move to the new id. Run a task that starts
a subagent: the session must keep the parent's id and must not show waiting
while the subagent works (this needs `rootConversationId` on the subagent's
events, which the 1.5.30 example does not show, or the helper's own record of
the conversation, K24 review). Ask the agent to start another conversation
through its conversations skill while a turn runs: the session must keep its id
and its status. Check that `/clear` fires `SessionStart` for the new id, since
the helper rebinds only on that event once the turn has stopped. Resume a
session and let a second conversation's hook run before the first
`SessionStart`: it must not take the session. Add a hook of your own to the
same file and restart the daemon: it must still be there, and Puddle's must
still run. Switch Puddle's hook off (`"enabled": false`): the next launch must
report `native_sync: fallback` and capture its ref from snapshots again. With an
agy older than 1.5.30, if one can be had, the hook may still run but must report
nothing: the session's status follows the screen and its ref comes from the
snapshot capture alone. Note
how long each `PreInvocation` hook takes on Windows, and which form the command
has. With the fake (K24 review) the plain form took a median of 417 ms and the
encoded PowerShell form, which a path with a space needs, 955 ms. Check that
`cmd /c` runs both forms as agy starts it.

**antigravity headless (1.5.30, K24):** before puddlang control is offered for
Antigravity, run `agy -p "Reply with OK" --output-format stream-json` signed
in, in a scratch worktree. The lines must be `init`, `step_update` and `result`
events as the adapter reads them, the `result` must say `SUCCESS` with exit 0,
and a second run with `--conversation <id>` must report the same id. Try an
unknown id too, and a run that needs a tool approval.

**codex login (0.177.4, K25):** sign in through Settings, Accounts. The login
terminal must run in `<account>/puddle-login`: Codex's folder-trust question, if
it asks one, must name that folder, and `config.toml` in the account may then
list it under `[projects]`, never Puddle's home. On Windows, after a first
sign-in, Codex may show its sandbox setup prompt (Set up default sandbox, which
needs Administrator, Use non-admin sandbox, or Quit). Puddle must not answer it:
nothing may be typed into the terminal by Puddle and no Windows permission prompt
may appear unless you choose the default option yourself. Choose Quit: the login
must end and the account must read signed in, noticed by the login watch (K21)
with the login in the new folder. The Windows login hint must name the prompt,
and the hint on Linux and macOS must not.

**gemini-cli specifically (0.73.0, K22):** sign in two Gemini accounts with two
different API keys. Each key must land in its own account's
`.gemini/gemini-credentials.json`, nothing may be added to the system keychain or
Windows credential store, and a session in each account must answer with its own
key. The login terminal must run in `<account>/puddle-login`, ask no trust
question there, and a session in a user's project must still ask whether to
trust it. That first session must report `native_sync: fallback` (Gemini runs
no Puddle hooks before the folder is trusted) and show the waiting status while
the question is open. After choosing Trust folder, the next Resume must report
`native_sync: full`, and a headless session in a folder that is still not
trusted must be refused before its first turn. With `GEMINI_API_KEY` set in the daemon's environment, neither account
may use it. Gemini's own `.env` lookup is not blocked: a `.env` or trusted
`.gemini/.env` in the project or a folder above it (the real home included)
still supplies a key to every account working there.

**opencode specifically:** run `opencode debug paths` with the account's env and
confirm every path points inside the puddle account dir.

## 3. Resume, per adapter

- **codex** — start a session, let it write a rollout, interrupt it, resume from
  the UI. History must come back. Confirm the API's `agent_session_ref` (joined
  from `agent_conversations`) is the rollout UUID and **not** the Puddle session
  id. On both the fresh launch and resume, the footer must name the session's
  worktree and current Git branch rather than `~`; run `pwd` inside Codex and
  confirm the absolute result equals `worktree_path`. If the ref *is* the Puddle id, `resolveSessionRef`'s
  10 s poll expired: check that the rollout appeared and widen it if needed.
  Also inspect `state_<n>.sqlite`: its top-level `threads` row should normally
  let puddle capture the ref before the rollout's first JSONL line is readable.
  Then create two Codex sessions concurrently in the same shared worktree and
  account: their refs must be distinct, and neither may be a rollout whose
  `session_meta.payload.parent_thread_id` is set. Restart the daemon and confirm
  each session restores its own history. Codex's `/resume` picker is its own
  cwd-filtered/index-backed UI; puddle restart resume is the explicit UUID path.
- **codex bypass-on-resume (openai/codex#9144)** — create a session with skip
  permissions on, resume it, then ask it to run a shell command. If it prompts
  for approval, the flag is accepted but not honoured on resume: record that in
  the adapter header and surface it in the UI rather than silently misleading
  the user.
- **codex permissions on resume (0.177.4, K25):** with the lifecycle bridge
  (`native_sync: full`), create a session with skip permissions on. Kill it and
  Resume: it must open with no "Permission overrides are not supported" error,
  the header must say YOLO mode and `/status` must say Full Access with
  approvals never. Use `/resume` and `/fork` inside Codex too: neither may be
  refused, and each must keep Full Access. Then turn the account's opt-in off
  (or close the profile gate) and Resume: Puddle must refuse with 409
  `skip_downgrade_unsupported` and its message, the session must still show
  skip permissions, and no "continuing with prompts on" notice may appear. With
  a second Codex account that did not opt in, open Continue on for the skip
  session: the dialog must say the switch is refused, keep Move session
  disabled, and never say that prompts return. Turn
  the opt-in back on and Resume: it must open with Full Access again. Create a
  session with skip off, Resume it, and check `/status` shows the account's
  ordinary permissions. In that skip-off session run `/resume` on a
  conversation that ran with Full Access: Codex must show Puddle's refusal,
  which says the session has skip-permissions off and to open the conversation
  with `/resume` in a session with skip-permissions on, or in Codex, and never
  says to allow skip-permissions. Do that from a skip-on session: it must open
  with Full Access, and its placement must show skip permissions. With the bridge unavailable (`native_sync: fallback`,
  `--no-daemon` on 0.164+), skip on must still resume with Full Access. With a
  Codex before 0.154, if one can be had, Resume must behave as before K25. A
  headless session's resume with skip on must keep Full Access.
- **opencode** — same interrupt/resume and concurrent shared-worktree cycle.
  Confirm both refs are distinct and `ses_`-prefixed, and that creation-time
  `discoverSessionRef` finds each one (the on-disk store layout under a
  redirected `XDG_DATA_HOME` is the part inferred rather than observed).
- **gemini-cli (read in the 0.73.0 bundle, K22, not yet run).** `--resume`
  matches a full UUID among the chats it lists, and lists only chats with
  resumable content. Verify on a signed-in account: a session with one prompt,
  interrupted and resumed from the UI, comes back with its history and the same
  `agent_session_ref`. Then create a session, send nothing, interrupt it and
  resume it: it must start a new conversation in the same placement, with a new
  `agent_session_ref`, a `session_ref_restarted` event naming the old ref and
  reason `unstarted`, and no prompt sent. With a runtime release from before
  `freshRefs: 1`, that Resume must answer 409 `conversation_restart_unsupported`
  and leave the placement as it was. Then create a session and quit Gemini at
  its first trust or auth question, before it saves a chat: Resume must start
  Gemini under the same `agent_session_ref` (`--session-id`, not `--resume`),
  record reason `absent` and show the "Started a new conversation" notice. For
  0.53.1, whether `--resume` took a UUID was never verified.

## 4. Missing-binary detection

With an agent's CLI absent from PATH (rename it, or just test an agent you have
not installed):

1. Settings → Accounts shows that agent's block with "Not installed — no
   `<binary>` on the daemon's PATH", and its **Add account** button is disabled.
2. Any existing account of that agent has a disabled **Login** button.
3. The profile panel shows the agent's group labelled "not installed" and its
   rows read `unavailable`, with no clickable sign-in.
4. `curl` the API directly to confirm the daemon refuses rather than relying on
   UI gating alone:
   ```
   curl -X POST -H "authorization: Bearer $TOKEN" localhost:7434/api/accounts/<id>/login
   # → 424 {"error":{"code":"agent_not_installed", ...}}
   ```
5. **The regression that motivated this:** the account's `logged_in` badge must
   be unchanged afterwards. Before the fix, a rejected create wrote
   `logged_in = false` and downgraded an authenticated account.
6. Install the CLI (or restore it to PATH) and, **without restarting the
   daemon**, wait ~30 s or refocus the tab: the controls must re-enable.

## 5. Tier-2 cross-agent hand-off (SPEC §14 acceptance test)

> hand off a claude session to codex — new session in the same worktree opens
> with the transcript summary as its first prompt

1. Run a claude-code session far enough to have real history (a few turns and
   at least one commit on its branch).
2. Session menu → **Continue on…** → pick a **codex** account under "Hand off to".
3. Confirm the lossy-hand-off warning, then check:
   - a **new** session appears, in the **same worktree path and branch**;
   - its first prompt contains the conversation summary, the `git log
     --oneline base..HEAD` output, and `git status --short`;
   - the previous agent's thinking blocks are **absent** (degraded by design);
   - the **original session is untouched** — same status, not killed;
   - both sessions carry linking events (`handed_off_to` / `handed_off_from`).
4. Repeat in the other direction (codex → claude-code) to exercise codex's
   `exportTranscript`.
5. Hand off **from** an opencode or gemini-cli session — neither implements
   `exportTranscript` for gemini, so this exercises the PTY-log-tail fallback.
   The prompt must still be non-empty and readable.

## 6. Native conversation switching and catalogue sync

Run each case in a project that shares a registered repository/worktree with a
second project. Keep two browser windows open for the multi-viewer checks.

1. Start one top-level conversation for each agent and verify its placement
   reports `native_sync: full`. For an unsupported CLI version or deliberately
   failed lifecycle bridge, verify the agent still starts directly, reports
   `fallback`, and shows one restrained warning; catalogue discovery must still
   work, but in-agent switches must not move the tab.
2. Exercise `/new`, `/clear`, and foreground `/fork` inside a supported agent. Both the saved
   original and new conversation must remain live in separate permanent Puddle
   terminal tabs in the same project/worktree; `/fork` must expose the source as
   parent. For a foreground creation that moves the TUI, the original resumes
   under a different runtime without a new prompt. For managed Codex 0.172+ `/new`, `/clear` and `/fork`, leave a shell running in the source,
   note its PID, then fork twice (including `/fork <name>`). The source should
   retain its PTY, shell PID, environment and branch ownership. Each fork should open in a separate permanent tab with the correct parent and accept its own next turn. Repeat with named and unnamed new and clear commands from a saved and a blank source. Both terminals should accept a first turn, and the fresh chat should have no parent or source messages. Closing a copy must leave the source and its shells usable.
   Type into both chats and verify independent responses, including immediate
   Codex reuse without an active-writer error. Repeat with the source initially
   a preview tab, and with a daemon disconnect during the native command.
   `/resume` instead switches placement and leaves its source exited.
   Claude 2.1.212+ with agent view enabled uses `/fork` for a native background
   copy instead: verify that the original Puddle terminal retains its identity,
   input and status while the copy waits or runs. Its inherited hooks must not
   rebind or complete the foreground conversation. On verified 2.1.318, the copy must attach automatically in another permanent
   Puddle tab. Closing a viewer or recovering its owner must preserve the worker;
   an explicit Puddle stop must end only that copy. After `/clear`, recover the new
   conversation and independently resume the saved old conversation. Native job
   launch IDs must not substitute for current conversation IDs. Unsupported
   supervisor versions must refuse attachment without launching a duplicate.
   With runtime 1.0 selected, live background attachment must refuse before
   launch intent and explain the runtime upgrade requirement. Selecting runtime
   1.1 permits explicit attachment; existing 1.0 owners remain adoptable.
   Automated turns must wait for a native clean-composer boundary after attachment.
   Shell tabs, exported environment, and detected app ports must follow. The
   target keeps its own Puddle title overlay and receives branch ownership.
3. Exercise `/compact`. It must not create or focus another placement. Repeat
   with Codex review/side threads, an OpenCode child session, and an agent
   subagent: none may switch the top-level placement.
4. Archive the currently live placement. Its runtime must stop and only that
   placement becomes archived. Resume it natively from another live placement:
   explicit native intent must unarchive and focus it. A background catalogue
   scan alone must never unarchive it.
5. Open conversation B while it already has a live Puddle runtime, then make
   runtime A resume B. A must stop as an expected exit and remain visible;
   viewers focused on A must focus B. Put B in the other project and confirm the
   viewer navigates there, using that project's saved layout and opening B as a
   preview only when absent. A second window not focused on A updates its lists
   without following.
6. Create two simultaneous native switches and two REST resumes of the same
   conversation. Exactly one runtime may remain. A REST loser must receive
   `409 conversation_live` with the existing session/project details, and the
   frontend must use those details to focus the owner.
7. Rename an inactive native conversation. Project activation or a watched
   store event must update its native title without changing its Puddle title.
   Delete its native data: only two successful scans may show “conversation
   missing”, and resume must be disabled. Recreate it and verify the badge
   disappears. A permission/read failure must never mark it missing.
8. Archive the second project and create another native conversation. No
   placement may appear there or in another profile. Unarchive the project and
   enter it: activation refresh should materialise the exited placement without
   waiting for a browser polling interval.
9. Restart the daemon from a plain shell with auto-resume on. Reconciliation
   must preserve one runtime owner per conversation and restore the correct
   placement, terminal segment, environment, and sidecar process roots.

### Codex conversation commands

| Command | Expected in a managed terminal |
| --- | --- |
| `/fork [name]` | Open a copy with history in a new Puddle tab. Keep the original runtime and shells on the original placement. |
| `/new [name]`, `/clear [name]` | Open a new tab with fresh model context. The original keeps its terminal and shells. Codex clears the display during `/clear` and redraws the saved conversation on reattachment. The default Ctrl+L binding clears only the display. |
| `/resume [id or name]`, `/agents`, `/subagents` | Resume selects saved work. The command center and subagent selector are native navigation. Listing, highlighting or reading history must not create a placement. A writer owned by another app can still prevent a native resume. |
| `/side`, `/btw`, `/review` | Side conversations and reviews belong to the native UI. Check that the main Puddle tab keeps its identity and that a side turn does not mark the main turn complete. |
| `/compact`, `/recap`, `/rename`, `/goal`, `/plan` | Continue in the current chat. Compact reduces model context, recap produces a summary, and rename changes the native title. An explicit plan handoff to a fresh chat follows the new-chat path. |
| `/copy`, `/export`, `/raw`, `/rollout` (when available) | Inspect or export the current transcript without changing the conversation. |
| `/archive`, `/delete`, `/exit`, `/quit` | After confirmation, Codex archives or deletes the chat and returns to the agent overview. Exiting the TUI ends the terminal session. Puddle must not reopen deleted work or count these actions as forks. |
| `/app`, `/import`, `/cd`, `/worktree` | Desktop handoff, history import and directory/worktree operations have their own native behavior and availability. They do not request a parallel copy of the active Puddle terminal. |

Settings and inspection commands such as `/model`, `/permissions`, `/status` and `/diff` keep the current chat. `/ps` and `/stop` operate on Codex background terminals. `/logout` affects the account.

Command availability and native semantics here refer to [Codex CLI 0.172.0](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/tui/src/slash_command.rs).
The opt-in daemon test `test/agents/codex/native-tui.test.ts` drives fork, new
and clear with the installed CLI, real PTYs and an isolated loopback model.

## 7. Inline terminal rendering and tab archiving

1. Ask an agent for a Mermaid flowchart with two subgraphs and a LaTeX equation
   enclosed in `$$`. Confirm both render directly over their source rows in
   light and dark themes, including when the agent strips the Mermaid fence.
   While the agent works on another turn, unchanged diagrams must remain visible.
2. Hover the terminal and use a block's source control. Confirm the literal
   source returns, can be selected/copied, and the eye restores rendering.
   Local selection and terminal find must reveal the original text. Invalid
   or incomplete source must remain readable.
3. Scroll part of a diagram above the viewport, resize the pane, switch tabs,
   and reload to replay history. Diagrams must track the corresponding rows
   without moving the prompt or changing terminal input. Use an alternate-screen
   program and exit it; its screen and the normal scrollback must stay separate.
4. Hover an agent tab and a plain terminal tab. The archive icon appears just
   before close, without widening the chip. Archive each and confirm its tab
   closes after success and the session moves into Archived, where it can be
   restored. Closing a tab alone must leave its session running. On a touch
   device the two controls must remain visible without hover.
