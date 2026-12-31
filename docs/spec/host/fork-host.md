# Host additions (fork)

Fork additions to the [specification](../../../SPEC.md). Each part names the SPEC section it extends. Upstream's topic files hold the base contract.

## 2. Architecture

Extends SPEC §2.

After `├── profiles/<profile_id>/sessions/<agent_type>/<store-key>/   # share`:

```text
├── profiles/<profile_id>/sessions/.merging/<agent_type>/   # a real account dir waiting to be merged into the store; empty unless a merge failed, finished by boot reconcile (§5)
├── profiles/<profile_id>/shared/<agent_type>/   # shared profile config, copied into each account while sharedAgentConfig is on (claude-code: CLAUDE.md, agents/*.md, output-styles/*.md, skills/<name>/) (§5)
```

## Local security (mandatory, Phase 1)

Extends SPEC §2.

**History grants (memory and history M12a).** A history grant lets one agent runtime search its own profile's past chats. The grant store (`security/history-grants.ts`) mints one after the reconciler attaches a session owner, and only for an independent owner with the agent role, launched interactive, whose adapter declares the skill (`declaresHistorySkill`, §5) and whose profile has `historySkill` on (§11). A runtime that a puddlang programme or a huddle spawned, every later runtime of such a placement (auto-resume and the owner's Resume included), a runtime a huddle lifecycle node resumed or restarted, and every runtime of a chat a peer started get none (`RuntimeStore.automatedLaunch`, kind `peer`). A chat a peer started is one whose `peer_links` row (§3) is a `child`, or a `move` with a caller. The owner's own root chat handed over (a `move` row with no caller) and a chat the owner started that a caller adopted keep their grant (open question 9 of the peer agents roadmap). Claude Code declares the skill from M14a, so interactive Claude sessions the owner starts from Puddle hold a grant while the setting is on. A token opens only the two agent history routes (§6, M12b): a fourth audience beside connection tokens, browser credentials and agent signal nonces, which never accepts any of them and which none of them accepts. Those routes refuse every `Origin` and any `Host` but loopback with the daemon's port, so a browser page reaches nothing, and no frontend gateway or connector forwards them. A grant is a random 256-bit token (`ph_` and 64 hex characters) and its own reply key (`phr_` and 64 hex characters). The daemon keeps only the token's SHA-256 digest, with the reply key, in memory, bound to one profile and one runtime. Nothing goes in SQLite, logs, events, launch records or environments. The plaintext token and the reply key are written only to the runtime's route file (§2 Persistent runtimes). On Linux and macOS that file is `0600` in three `0700` folders checked before each write. On Windows it inherits the runtime folder's ACL from the home. Each attach rotates the grant: the new file is written before the old token stops. A token works until the next attach of its runtime, its retirement, the setting turning off, the profile's deletion or the daemon stopping, whichever comes first, with no timer. Revocation is synchronous, so a token is dead before the route file is removed. A stopped or crashed daemon leaves route files whose tokens are dead. A reply key never opens anything: the lookup refuses its shape. One exception is accepted (contract T17): terminals and extra shells inherit the daemon's own process environment, so a daemon started with `PUDDLE_AGENT_HELPER_DIR` set (a `nohup` or `none` installation started from inside a Puddle agent's shell, or a developer's run) hands that value to them, and a script run there would read another runtime's route file. Production services start with a clean environment.

**Peer grants (peer agents X10).** A peer grant lets one agent runtime reach other chats of its own profile through the peer helper (§2 Persistent runtimes). It is a fifth audience beside connection tokens, browser credentials, agent signal nonces and history grants, and accepts none of them. The store is `security/peer-grants.ts`, with the token shapes in `security/peer-token.ts`: a token `pp_` and 64 hex characters and a reply key `ppr_` and 64 hex characters. The daemon keeps only the token's SHA-256 digest, with the reply key, in memory, bound to one profile, one runtime and one scope. Nothing goes in SQLite, logs, events, launch records, environments, arguments or URLs. The reconciler tells the history store and then the peer store of each attach and retirement, and one that throws never skips the other. A grant is minted only after the daemon listens, and only when every rule of roadmap 3.3 holds. The binding's role is session, its launch record parses, matches the binding and names a provider. The profile's `peerControl` is on and the profile is not being deleted. The chat's own `peer_control` is not false, read on the placement the runtime now serves. The chat is not taken over (`peer_links.owner_took_over_at`). The launch is not a programme, huddle spawn or huddle lifecycle launch: the `peer` kind of `automatedLaunch` is not excluded. The pinned helper record lists `puddle-peer.mjs`. The scope is then `caller` unless one of three things withholds it: the account may not call (`peer_access` other than `full` or `call_only`, a logged-out account or one of another profile), the profile set `peerLimits.maxDepth` and the chat's depth is not below it, or the runtime's latest launch or resume came through a remote lease. A chat a peer started then holds `child`, and any other chat holds no grant. Unlike the history grant, every attach and every change that can narrow a grant revokes the old token synchronously and only then queues a fresh check, so a token is dead before its new file is written. Those changes are the profile switch, a set or cleared `maxDepth`, the chat's switch, the owner's takeover of the chat and his hand back (X17), an account's `peer_access` or login, the profile's deletion and the daemon's close. A token works until one of them, its runtime's retirement or the daemon stopping, with no timer and no fixed number of holders. A reply key never opens anything. The route file writes join the history route writes in the last stage of the maintenance pause, for host updates and release collection alike.

**The same-user ceiling.** A chat runs as the owner's OS user, and no peer grant changes that. Two ways around a grant are known, and neither is defended. A chat that opens the host control endpoint (`security/control.ts`) is issued host-wide authority, whatever its grant allows. A chat that reads another runtime's `runtimes/<id>/peer-route.json` holds that runtime's grant, scope and depth, and the history route files can be read the same way. The tree, depth, takeover and per-chat switch therefore hold only for chats that use the helper as given. Binding a request to the runtime's own processes is roadmap X33, built only if the owner asks for it. The peer routes (X11) state both forms in their own terms: the guard checks a token, never which process sent it, so a chat holding another runtime's token reaches what that token allows, and a chat that opens host control needs no token at all.

**The runaway bound (peer agents D25).** Puddle sets no default limit on peer use. Every `peerLimits` field starts unset, and a start checks a limit only when it is set (`peers/start.ts`). So with no limits set one chat can start as many chats as it likes, and each of those can start more. Four things still bound a tree:

- The host's memory admission for new runtimes (`runtime/resources/host/bootstrap.ts`) refuses a launch once the sealed capacity is spent, with 503 `runtime_memory_unavailable` (`runtime/lifecycle/launcher.ts`). It charges fixed units, not real memory. The capacity is a quarter of physical or constrained memory, at most 8 GiB, and each runtime is charged at least 40 MiB plus eight times its launch record (`runtime/resources/host/policy.ts`). So at most about 100 runtimes live on a 16 GiB host, and about 200 on any host. It does not measure the CLIs' real memory, CPU or provider spend. It is host-wide, so once it is full the owner's own new chats and terminals are refused too.
- Each provider's own subscription limit. A start on an account Puddle already knows is limited is refused with `account_limited`.
- The owner's stop of a tree: "Stop chats this chat started" and "Stop all peer chats" (`POST /api/sessions/:id/peers/stop`).
- Any limit the owner sets in Settings (§11).

The request flood guard (`peers/limits.ts`) is not one of them: it counts only cheap reads and never refuses a start or an ask.

## Persistent runtimes (0.4.0)

Extends SPEC §2.

Each runtime folder may hold a history route file, `runtimes/<runtime id>/history-route.json`,
beside the `helpers/` folder every agent launch already names in `PUDDLE_AGENT_HELPER_DIR`
(memory and history M12a). Its content is exactly one JSON line,
`{"version":1,"url":"http://127.0.0.1:<port>","token":"ph_…","reply":"phr_…"}`, with the
port in plain decimal. The daemon writes it after it listens, through a fixed temporary
file `history-route.json.tmp` in the same folder and a rename, and never creates a folder
to do so. It removes the file on retirement, when the profile's `historySkill` turns off,
on the profile's deletion, when an attach finds the runtime no longer eligible and after a
failed write. A grant never changes a launch record, a launch environment, a resume or the
version probe's key, so a launch is the same with the skill on or off (contract S1). The
offline removal phase mints nothing. Runtime storage accounting counts the file as
metadata and its temporary name as temporary.

Each runtime folder may also hold a peer route file, `runtimes/<runtime id>/peer-route.json`
(peer agents X10). Its content is exactly one JSON object,
`{"version":1,"url":"http://127.0.0.1:<port>","token":"pp_…","reply":"ppr_…","scope":"caller"}`,
with `scope` either `caller` or `child`. It is written by the history route's own private
writer, through the fixed temporary file `peer-route.json.tmp` and a rename, and is removed
on retirement and whenever a fresh check grants nothing or a write fails. A grant never
changes a launch record, a launch environment or a binding row. The origin of a launch or
resume is recorded beside the binding in `runtime_launch_origins` (§3), never in the
launch record. Runtime storage accounting counts the file as metadata and its temporary
name as temporary.

An agent runtime folder may also hold `runtimes/<runtime id>/lifecycle-fallback.json`
(peer agents X36). The owner writes it once, the first time the agent loses exact
lifecycle control, as one JSON line `{"version":1,"reason":"…","at":"<ISO time>"}`.
The reason is `client_closed` (the terminal's bridge connection closed before disposal),
`signal_failed` (a lifecycle signal could not be delivered), `start_failed` (the launch's
control channel failed to start, such as the Codex app-server missing its 5 second
readiness deadline) or `unspecified` (an adapter that names none). A later loss changes
nothing. An ordinary exit closes the bridge connection before the owner has seen the
PTY exit, so `client_closed` is written only when the agent is still open 10 seconds
after the loss, with the time of the loss. An agent closed within that grace leaves no
file. The grace timer runs only after such a loss and is cleared when the agent closes. It is written with the route files' private writer through the fixed temporary
file `lifecycle-fallback.json.tmp` and a rename, never creates a folder and never fails a
launch. It is not part of the published runtime state or any wire shape, so it adds no
protocol or capability. Runtime storage accounting counts it as metadata and its
temporary name as temporary.

Owner screen checks (peer agents X41). An interactive agent launch's control gets the
agent screen from its owner as `screen` in its launch context, so a control can write a
key only after it has seen the screen. `capture()` reads the screen's revision and then its
text, as the prompt answer check does. The text is the last 32 visible rows of the agent
terminal as plain text, each row as drawn on its own line (`PtyManager.statusRows`, peer
agents X49). The joined read (`statusOutput`), which reads a soft-wrapped row onto the row
above it, stays for the status detector, the prompt answer check and the login watch. A
full-width rule followed with no line break by the next row flags that row wrapped, so the
joined read would show the rule and the next row as one line. The revision is the emulator's
accepted-output count (`statusRevision`), null while a native switch freezes the screen,
and `revision()` reads it with no await, so a later different value means output arrived
after the capture. `onOutput` adds a listener that the owner calls once per agent output
chunk, after the status detector has read it. A listener that throws stops neither the
others nor the output path. Its removal returns true only when the listener was still kept.
Closing the agent drops every listener, and one added after close is never kept. No timer is added:
listeners run only when the agent prints. Headless launches get no screen, and neither
does an owner that cannot give both the text and the revision. Only Claude Code's
composer rules read it (X43). It is owner code that a new runtime pins, so it changes no wire shape, no
capability and no runtime protocol, and an older live owner keeps running without it.

Every agent runtime pins the peer helper, `helpers/puddle-peer.mjs`, beside its adapter's
own helpers (peer agents X9, `docs/roadmap/peer-agents.md` 3.11). It is a core asset, merged
before the single pin of the runtime's helpers, so every agent launch, Codex included, now
has `PUDDLE_AGENT_HELPER_DIR`, `PUDDLE_AGENT_HELPER_NODE` and `PUDDLE_AGENT_TURN_STATE_DIR`.
An adapter may not declare the same file name. The helper changes no launch record. It is
generated into `daemon/src/peers/helper/assets.ts` by `scripts/build-peer-helper.mjs`
(`--check` finds drift), and its number, `PEER_HELPER_VERSION`, is `peerHelper` in
`RUNTIME_AGENT_CAPABILITIES.json` (§5). Helper 2 (X15) sends `report` from either scope.
Helper 3 (X39) prints one fixed line `What to do: <advice>` after a settled ask that did not
complete and carries a `reason`, from a table in the helper by reason code, with one generic
line for a code it does not know. It prints none under `--json` and changes no exit code.
The daemon still serves helpers 1 and 2, which print the reason as a plain `reason: <code>`
line and no advice. Helper 4 (X46) changes the `not_acknowledged` advice to not asking that
chat again, and prints one fixed `What to do:` line after a `peer_prompt_unsent` refusal,
never under `--json`. The daemon serves helpers 1 to 4, and helper 3 prints that refusal with
no advice. Helper 5 (X47) adds one fixed line for the reason `permission_needed`: the headless
peer needed a tool the account asks about, nobody can answer there, so do not resend, tell
the owner or start an interactive peer. The daemon serves helpers 1 to 5, and helper 4 prints
that reason with its line for a reason it does not know. The helper imports only Node's own modules and reads
no environment variable. It reads one file of its own, `peer-route.json` in the runtime
folder that holds its `helpers` folder, after checking that folder sits at
`runtimes/<id>/helpers`, with the history script's ownership, mode and handle checks. It
sends only to `127.0.0.1`, sends `Puddle-Peer-Helper: <number>` on every request and sends
nothing but a probe, `GET /agent-peer`, until the probe answers with the route file's reply
key in `Puddle-Peer-Reply`. Prompts, instructions, notes and reports come only from a file
or standard input, never an argument. A UTF-8 BOM is dropped, a UTF-16 file with a BOM is
decoded, CRLF and lone CR become LF, and any other control character but tab refuses with
`prompt_control_bytes` and its offset before anything is sent. Every mutating verb prints
`request: <id>` to standard error before it sends. A lost reply, a 401 or a changed grant
after the body was sent, or a server error, leads to one read-only observe call for that
id and exit 7, never a second send. `start`, `set` and `move` wait up to 90 s for their
reply and every other call up to 20 s, after which the reply counts as lost. 409
`helper_outdated` and a 404 for a route this daemon does not have exit 8. A start whose
reply names no chat sends no prompt and exits 7. `consult` stops its child after the
answer, but never after `owner_took_over` or `owner_answered`, since the owner is then
using that chat. `steer` prints and acknowledges a reply that completed while it was being
cancelled before it sends the new ask. With `--json` each run prints one JSON document:
a single-step verb prints the daemon's body as it came, or `{ error, observed }`, and
`start`, `consult`, `ask`, `steer` and `relay` print their steps by name (`start`,
`cancel`, `settled`, `ask`, `wait`, `stop`, `observed`, `error`). Replies and reports are printed between two fence lines that carry
one fresh 16-hex nonce, and a body line that starts with `---` gets one leading space. The
exit codes are 0 done, 2 usage, 3 still running, 4 waiting on the owner (probable), 5
refused, 6 the peer failed, 7 uncertain and 8 not set up, outdated or unreachable. The
daemon writes `peer-route.json` (X10) and serves the probe, `whoami`, `list` and `chats`
(X11, §6 "Peers"). The guide and every verb that changes something have no route yet, so
they exit 8.

What a viewer's terminal sends on its own is never the owner typing (peer agents X50,
`pty/terminal-reports.ts`). A message that holds only device replies, focus reports,
colour, mode and version replies, and pointer reports of every kind (press, release,
wheel and motion, SGR and legacy) goes to the runtime owner with `source: 'script'`,
which every owner release already reads that way. The owner applies the same test
itself, for a daemon that still says `human`: such a message retires no prompt record,
ends no automated turn, finishes no ask and sets no draft guard. Keys count, cursor keys
included because they can recall history into the composer, and so do pastes and any
message that mixes a report with a key. The bytes reach the PTY unchanged and in order in
every case. The legacy in-process path raises no `input` event for such a message.

An exact ask reads its committed result every 100 ms while its turn is open
(`RuntimeProgrammeTurns.askFor`). A caller may pass a wake source instead (peer
agents X30). The store that writes a settled turn result
(`RuntimeObservationStore`) then notes it to `RuntimeResultSettles`
(`db/stores/runtime-results/settle.ts`, one per database). The event fires in a
microtask, after the outermost transaction has committed, and only when the
committed row reads settled, so a write that rolled back wakes nothing. Nothing is
queued for a turn nobody waits on. The woken ask still has a fallback read that
starts at 100 ms and doubles to 2 s, so a missed event costs at most one 2 s wait
and an open ask reads about once per 2 s. Puddlang and huddle asks pass no wake
source and keep the 100 ms read. Peer asks (X13) pass one. Each read of an open
peer ask also observes whether the child works or waits on its owner, and writes
its `peer_turns` row only when that changes, so an open ask commits no write per
read (peer agents X23).

## Writers into account config

Extends SPEC §2.

Writers into an account's config directory follow two rules (`agents/accounts/`). New writers first check the directory with `assertPuddleOwnedConfigDir`: it must be a real directory, not a symlink, whose real path lies under the real `profiles/` directory, so a corrupted `config_dir` row or a symlinked parent cannot aim a write at `~/.claude`. JSON files such as claude-code's `settings.json` change only through `updateJsonFile`, which writes a temporary file beside the original and renames it over, reruns the change when another writer modified the file in between (three attempts), refuses to follow a symlink at the file's path, and reports a corrupt file with a fixed message that never quotes its content. New writers abort on a corrupt file. The status line and status hook installers still replace a corrupt `settings.json` with their own keys, and the owner's turn hook installer aborts. An imported claude-code `settings.json` that is a symlink (a dotfiles repository, for example) is replaced by a regular 0600 copy of its target at import, and again at startup for accounts imported earlier. The target is only read. A dangling link is removed. A link to anything other than a regular file of at most 1 MiB, or to a `.credentials.json`, is refused and left in place. A failed setup step at startup is logged and the login check still runs.

The one setting Puddle raises in every account is the agent's transcript retention (§5, "Transcript retention floor"). For claude-code that is `cleanupPeriodDays` in `settings.json`, written only after the owned-directory check and the value check in `claude-code/settings-rules.ts`.

With a profile's `sharedAgentConfig` on, Puddle also copies shared files into each account (§5, "Shared profile config"): for claude-code, `CLAUDE.md` and the files directly inside `agents/` and `output-styles/`, one directory link per shared skill at `skills/<name>`, the top-level keys of the shared settings overlay merged into `settings.json` (never `hooks`, `statusLine`, `cleanupPeriodDays` or `autoMemoryDirectory`), the shared MCP servers merged by name into the top-level `mcpServers` key of an existing `.claude.json` while no session runs on the account (every other key of that file is kept as it was), plus the account's own ledger `puddle-shared.json` and one per-launch settings file per session, `puddle-launch/<session-id>.json` (§5, "Per-repository shared memory"). The profile's shared folder also gains `memory/<key>/`, one auto memory folder per repository. Nothing else in the account is written for it, only copies the ledger records as written by Puddle are ever removed, and only links it records as created by Puddle are ever unlinked. With a profile's `historySkill` on (the default), Puddle also writes the past-chat search skill into each Claude Code account it created (§5, "History skill"): the folder `skills/puddle-history/`, its ledger `puddle-skills.json` and, only while a swap runs, the staging folder `puddle-skills-staging/`. It removes only a copy its ledger records and that is unchanged, and never changes an edited copy or a skill of that name the owner made. With a profile's `peerControl` on, Puddle also writes the peer skill folder `skills/puddle-peers/` into each Claude Code account it created whose `peer_access` is `full` or `call_only` (§5, "Peer skill"), under the same ledger, staging folder and rules.

A migration copies the session's task list into the target account (§5, "Task carry-over"): for claude-code `tasks/<session id>/` and the legacy `todos/<id>*.json` files. Source files are never moved or deleted, and a failed launch removes only the files that copy created.
