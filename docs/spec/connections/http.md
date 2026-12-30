# HTTP routes and application contracts

[Back to SPEC](../../../SPEC.md)

Lifecycle launch resources may expose `AgentControl`: `ready` and
`ask(prompt, signal, outputSchema?)`. All four provider folders own interactive
and headless launch resources. Interactive is the default: Codex uses
its TUI app-server proxy. Claude Code, OpenCode and Gemini CLI use native hooks/plugins with exact prompt hashes/turn markers and bounded
assistant replies. Human input/native switches reject pending hook-driven asks;
busy runtimes and existing drafts reject new asks. Claude/Gemini completion is a
native hook boundary; other user hooks can request further work afterwards.

Headless mode runs the actual CLI's structured non-interactive interface inside
a persistent transcript PTY. The adapter owns flags, account isolation and native
JSON parsing; shared `agents/headless/` owns transport, bounds and process cleanup.
Each ask resumes the exact recorded native conversation and requires a native
success result plus exit zero. Ctrl+C cancels the active process group. Mode
selection never enables bypass flags. `spawn({mode})` is internal to Puddlang;
ordinary REST session creation stays interactive. Headless launch failures cannot
fall back to a different mode. Fallback interactive runtimes have no Puddlang
control channel. Catalogue discovery stays metadata-only and never binds a
headless runtime. See [the usage guide](../../guides/puddlang.md) for mode limitations.

## Route reference

Use this list to locate operations. The [shared schemas](../../../packages/shared/src/api) define current request and response shapes. See [protocol compatibility](compatibility.md) for the handshake.

```
Storage    GET  /api/storage                 # local/SSH host storage and persistence health
Version    GET  /api/version                 # {version, protocol: {major, minor}} — the handshake endpoint (see Protocol versioning below)
Puddlang   GET  /api/puddlang/:profile/context
           POST /api/puddlang/:profile/runs      # source/input, UUID, accounts/limits; 202 run record
           GET  /api/puddlang/:profile/runs/:id
           GET  /api/puddlang/:profile/runs/:id/events?after=0   # pages of up to 100 events
           POST /api/puddlang/:profile/runs/:id/cancel
                # protocol 24.0; local/SSH only, excluded from remote leases and relay allowlist
           GET  /api/puddlang/:profile/runs/:id/outcomes?after=<operation-id>  # 26.1; bounded metadata
           POST /api/puddlang/:profile/runs/:id/outcomes/:operation          # 26.1; exact read/discard fingerprint
Signal     POST /agent-signal {nonce, state} | {nonce,event,agent_session_ref?,cwd,source,parent_agent_session_ref?,native_title?,native_created_at?,native_updated_at?}
                | {nonce,event,agent_session_ref,turn_id,prompt_hash?,reply?,error?}
                # status, lifecycle or bounded turn side-channel (§4), OUTSIDE /api: no bearer;
                # per-runtime nonce is auth, 404 on unknown/stale; never proxied by frontends
Profiles   GET  /api/profiles                POST /api/profiles {name, branch_prefix?}   # ids are 10-hex handles, like projects
           PATCH /api/profiles/:id {name?, branch_prefix?}   # rename (display label, UNIQUE → 409) and/or set branch prefix; dirs are id-keyed so a rename touches nothing on disk
           DELETE /api/profiles/:id                  # 409 while sessions are non-archived or puddlang runs are active; cascades rows + removes its dir
           GET  /api/profiles/:id/settings   PATCH (profile-scope settings JSON — §11 Settings)
           GET  /api/profiles/:id/state      PUT (the profile's ui_state JSON — one workspace shared across its projects; debounced writes; 404 no_state until first write, no cross-profile seeding — §11)
           POST /api/profiles/:id/untitled   # new worktree-agnostic draft in profiles/<id>/untitled/ → {name: untitled-<n>.md} (10.3, §8)
           GET  /api/profiles/:id/untitled/:name   PUT {content}   DELETE      # draft content round-trip; the name pattern is the traversal guard
Config     GET  /api/config                  PATCH (daemon-scope settings; affects all profiles; the port lives in config.json / --port only and is never surfaced in the UI)
Host       GET  /api/host                    # daemon identity {username, hostname, home, displayName?} — the UI's location indicator; displayName is config.json's user-chosen host label, shown in place of the hostname when set (ssh commands always use the real hostname); the origin/port never appears in the UI
Agents     GET  /api/agents                  # registered adapters: id, display name, capabilities the UI gates on,
                                             # plus `binary` and `available` (is that executable on the daemon's PATH)
Accounts   GET  /api/accounts?profile=…      POST /api/accounts {profile_id, agent_type, label, skip_permissions_default?, import_dir?}   # import_dir: copy a pre-existing config dir (§2)
           PATCH /api/accounts/:id {label?, skip_permissions_default?}   # rename (label only; config dir stays put) + §11 gate opt-in
           DELETE /api/accounts/:id                  # 409 while any of its sessions is non-archived; removes the config dir (logs the account out)
           POST /api/accounts/:id/login      # spawns interactive login PTY; UI attaches like a session; response may carry an adapter `hint` (13.1) the dialogue shows
           GET  /api/accounts/:id/usage      # session counts + last activity (puddle); best-effort agent token totals; live_usage (context fill %, cost) via the status line; subscription rate-limit windows via the agent's own CLI (logged-in accounts, daemon-cached) — all nullable
Repos      GET  /api/fs/dirs?prefix=…        # directory autocomplete for repo registration (dirs only, dotdirs included, is_git flag)
           GET  /api/repos                   POST /api/repos {path, default_base_branch?, onboarding_notes?, fetch_enabled?}   # omitted/empty base follows the clone's current branch on every new session (detached → main)
           PATCH /api/repos/:id               # same fields (onboarding_notes also updatable via the .puddle marker-file sync — §4)
           POST  /api/repos/:id/fetch         # manual fetch now; path must be an existing git repo (validated on POST; ~ expands on the host; re-registering a known path returns it)
           GET   /api/repos/:id/branches      # local + fetched remote heads, deduped, default base first; entries are {name, is_session, session_title} so pickers can label puddle-owned branches
           GET   /api/repos/:id/worktrees     # {worktrees:[{path,branch,is_primary,dirty,local_only}], orphan_branches:[{name,local_only}]}; feeds the join picker (§4) and worktree manager (§8)
           DELETE /api/repos/:id/worktrees?path=            # prune a worktree dir (branch kept); refuses clone/dirty/live-session (§8)
           DELETE /api/repos/:id/branches?name=&confirm=    # delete an orphaned branch (no worktree); refuses branch_in_use; confirm required when local-only (§8)
Projects   GET  /api/projects?profile=…      POST /api/projects {profile_id, repo_id, name}   # ids are 10-hex handles (/project/:id)
           PATCH /api/projects/:id {name?, archived?}   # rename (UNIQUE(profile,name) → 409) and/or archive (reversible hide, §11)
           GET  /api/projects/:id            # detail incl. sessions with status
           POST /api/projects/:id/archive
           POST /api/projects/:id/conversations/refresh # 204 immediately; coalesced activation-driven native scan
Sessions   GET  /api/sessions?project=…&status=…
           POST /api/sessions {project_id, account_id?, kind?, base_branch?, branch?, separate_branch?, cwd?, title?, prompt?, skip_permissions?}
                # kind defaults 'agent' (needs account_id); kind:'terminal' spawns a plain shell with
                # no account/agent and defaults separate_branch to false (§4 Terminal sessions)
                # agents whose CLIs mint conversation ids return immediately with agent_session_ref:null;
                # the daemon captures and persists the native ref asynchronously (§5)
                # cwd: TERMINAL only (400 cwd_terminal_only otherwise) — a worktree-relative directory
                # the shell starts in, confined to the worktree and persisted, so a resume
                # returns to it (400 cwd_not_a_directory if it is not one) (§4, §8)
                # separate_branch defaults true for agents; false = work directly on the base branch in a
                # shared worktree (§4 Relaxed isolation) — branch must then be absent (400 branch_with_shared)
                # branch naming: requested branch → prefix + title slug → prefix + first words of the
                # prompt → prefix + a memorable adjective-noun-element triple (quiet-tarn-fire) — never a uuid fragment
                # skip_permissions is honoured only if the profile gate AND the account opt-in allow it;
                # otherwise the request is rejected (400) — enforced server-side, no CLI/API bypass
           GET  /api/sessions/:id            # detail incl. git summary and optional conversation_id,
                # parent_conversation_id, conversation_missing, branch_owner, native_sync;
                # agent_session_ref/agent_title remain public join fields, not placement columns
           PATCH /api/sessions/:id {title?}   # rename (does not rename the git branch)
           POST /api/sessions/:id/resume | /kill                # lifecycle
           POST /api/sessions/:id/archive | /unarchive          # reversible hide, no body (§4): archive kills a live
                # session first, keeps the worktree/branch/conversation, and is idempotent on an archived one;
                # unarchive → exited (resume disabled if worktree gone)
           POST /api/sessions/:id/migrate {account_id}    # tier-1: same agent, resume on another account (§5) — IMPLEMENTED
                # validations in order: target exists (404) → same profile (400 cross_profile_account) →
                # same agent_type (400 agent_mismatch) → not the current account (400 same_account) →
                # not archived (409 session_archived) → target logged in (409 account_logged_out) →
                # conversation reachable (409 migration_unsupported when neither the shared store nor a
                # migrateSession hook can carry it). A live session is killed first; skip_permissions is
                # re-evaluated for the target (§11.4). Returns the resumed session detail.
           POST /api/sessions/:id/handoff {account_id}    # tier-2 cross-agent hand-off; returns the NEW session
                # handoff order: same profile (400 cross_profile_account) → a DIFFERENT agent (400 same_agent —
                # same-agent targets belong on /migrate) → not a terminal session (400 not_migratable) →
                # not archived (409 session_archived) → worktree present (409 worktree_missing) → target agent
                # installed (424 agent_not_installed) and logged in (409 account_logged_out). The new session
                # joins the source's worktree and branch; the SOURCE IS LEFT RUNNING and untouched, and the two
                # are linked by `handed_off_to` / `handed_off_from` events.
           GET  /api/sessions/:id/env        # captured env (§4): names + byte sizes + optional values (16.2)
           DELETE /api/sessions/:id/env      # drop every captured var (new spawns stop receiving them); returns {cleared}
Scratchpad GET  /api/scratchpad?profile=…&project=…   # profile-scoped + the project's own, ordered
           POST /api/scratchpad {profile_id, scope, project_id?, body, title?, tags?, agent_type?}
           PATCH/DELETE /api/scratchpad/:id   # PATCH position = drag-reorder (fractional midpoint)
Layouts    GET  /api/layouts?profile=…&project=…   # saved layouts (12.2): profile-scoped + the project's
           #                                         own, by name; without `project`, ALL of the profile's
           POST /api/layouts {profile_id, scope, project_id?, name, layout_tree, active_session?}
           PATCH/DELETE /api/layouts/:id      # PATCH name = rename; layout_tree (+active_session) = save over
Compile   GET  /api/compilation/capabilities # daemon-host provider availability, source/input extensions, executor, eager support (17.1)
           POST /api/compilation/run           # {source:{session,path,root?},provider?} → provider/executor/revision/resolved source/artefacts/terminal?
           PUT  /api/compilation/mode          # the same target + on_demand|eager; eager registers observation and performs an initial build
           POST /api/compilation/status        # pollable per-target mode/run/result/error state for eager builds
           POST/PUT /api/compilation/settings  # per-file command lookup/override; inherits profile language defaults (17.3, 24.4)
           POST/PUT /api/compilation/defaults  # {profile_id,provider} lookup; PUT adds mode,command (null resets) (24.4)
Notebooks GET  /api/notebooks/kernels         # installed host kernels, cached bounded discovery (24.6)
           POST /api/notebooks/status          # {source} → stopped/starting/idle/busy/dead + selected kernel
           POST /api/notebooks/kernel          # {source,action:select|interrupt|restart|shutdown|select-python|install-python,kernel?,python?}
           POST /api/notebooks/environments    # {source} → bounded Python discovery, including missing packages (25.1)
LaTeX     POST /api/latex/synctex              # managed PDF target + page/x/y → confined rooted source + line/column (17.1, §8)
Files      GET  /api/worktrees/:sid/tree?path=…      # + optional absolute `root=` (10.2): browse override for parent-directory
           GET  /api/worktrees/:sid/file?path=…      #   navigation (§8) — on GET tree/file/media/download, the file PUT (10.4,
           #                                             so external tabs save to the file they read), since 12.3 the fs
           #                                             mutations + upload (making the browse tree the worktree tree), and
           #                                             since 12.4 the git family below. Every path stays
           #                                             `containedPath`-confined under the OVERRIDDEN root, and each
           #                                             mutation's returned `path` is relative to it. Body paths stay relative:
           #                                             an absolute one is still a 400 `path_outside_worktree`.
           # `:sid` = the NIL uuid (12.4): a DIRECTORY target — no session, work against `root=` (400 `root_required`
           #                                             without it). What binds the left sidebar to a project's own repository
           #                                             directory when no session qualifies (§8); a `base` diff then compares
           #                                             against the default branch of the repo registered at that path, else
           #                                             `HEAD`. The nil uuid is already a valid `sessionId` (10.3), so nothing
           #                                             persisted had to change.
           #                                         # file GET: 5 MiB read cap (413 `file_too_large`)
                PUT (write; body = full content; optimistic `expected_mtime_ms` — mismatch or a file that
                # no longer exists → 409 `stale_file`; omit it to overwrite unconditionally)
           GET  /api/worktrees/:sid/resolve?path=…&line=…&root=… # validates terminal/palette path targets; root supports a directory target
           POST /api/worktrees/:sid/paste {mime, data}      # base64 clipboard image → .puddle/pastes/; returns {path} relative to the worktree (§7)
           POST /api/worktrees/:sid/upload?dir=…            # multipart file upload into a worktree directory, path-contained (drag-in transfer — §8);
                # a multipart filename may carry a dir-relative path (folder drops) — intermediate directories are created, `..`/`.` segments dropped, never resolved;
                # 512 MiB actual-byte per-request cap (413 `upload_too_large`), enforced while streaming into private disk staging; up to 10,000 files / 8 MiB of relative filenames per request — the web batches big drops into ~64 MiB requests; a same-name file already there is overwritten silently
           GET  /api/worktrees/:sid/download?path=…         # file → bytes; directory → zip stream excluding `.git` and symlinks (Content-Disposition attachment) (§8)
                # asynchronous traversal, one active file plus one successor; ZIP metadata capped at 10,000 files / 8 MiB of paths / depth 128; exceeding a bound fails the stream rather than returning a truncated archive
                # uploads and directory downloads share four active transfer slots (503 `transfer_busy`); cancellation closes source streams and enumeration handles
                # uploads validate the complete multipart body before destination writes, preserve symlink/hard-link/mode overwrite semantics, and remove private staging on success/failure/cancellation; cancellation during commit finishes the current file and stops between files (a batch is not a filesystem transaction)
           GET  /api/worktrees/:sid/media?path=…            # file → raw bytes with its real content-type (image/*, video/*, audio/*, application/pdf) + inline disposition, for the media viewer; octet-stream fallback for unknown types (§8)
           GET  /api/worktrees/:sid/preview-asset?path=…    # 21.1: optional validated root; up to 8 MiB as {mime,data} (base64), bounded JSON for encrypted remote previews; 413 preview_too_large above the cap
           POST /api/worktrees/:sid/create {path, kind:file|dir}   # empty file / mkdir -p; 409 `already_exists`; path-contained (§8)
           POST /api/worktrees/:sid/rename {from, to}       # one fs.rename — rename or move; 404 missing, 409 `already_exists` (§8)
           POST /api/worktrees/:sid/copy   {from, to}       # recursive copy; `to` auto-suffixed ` copy` on collision; returns the final {path} (§8)
           POST /api/worktrees/:sid/transfer?root=…          # 16.3: {operation:copy|move, source:{session_id,root?}, from, to};
                # server-local cross-filetree transfer into the URL/root-addressed destination; copy suffixes collisions,
                # move rejects them and falls back to copy-then-delete only when rename crosses filesystems (§8)
           POST /api/worktrees/:sid/delete {path}           # recursive remove — no host trash (§8)
Git        # every route below takes the same optional absolute `root=` since 12.4 (ignored before it), so the
           # Changes, History, and Search navigators can report a DIRECTORY target's git state (the nil `:sid` above)
Git        GET  /api/worktrees/:sid/git-status                # whole-worktree porcelain map [{path, status}] for tree decorations; status ∈ untracked|modified|added|deleted|renamed|conflicted|ignored (§8)
           GET  /api/worktrees/:sid/git-repositories          # 15.3: owning + ignored nested repositories + recursive submodules;
                # porcelain-v2 branch/upstream/ahead/behind metadata and staged/unstaged/conflict groups; explorer entries rebased to visible root
           GET  /api/worktrees/:sid/diff?against=base|head|<sha>&area=staged|unstaged   # name-status list; `against=base` resolves to the
                # merge-base of the base branch (`origin/<base>` when it exists, else local) and HEAD;
                # `against=head` without area is working tree vs. HEAD; staged is HEAD→index, unstaged is index→working tree
           GET  /api/worktrees/:sid/file-at?ref=…&path=…      # blob content for DiffEditor 'original'
           GET  /api/worktrees/:sid/index-file?path=…         # deepest owning repository's index blob (staged/unstaged diff side)
           GET  /api/worktrees/:sid/git-original?path=…       # deepest owning repository's HEAD baseline for ordinary-editor gutter indicators;
                # explicitly reports outside/ignored/untracked/unborn/binary cases and follows staged renames back to the HEAD path
           POST /api/worktrees/:sid/git-stage|git-unstage     # {repository, paths}; literal repository-relative confined pathspecs
           POST /api/worktrees/:sid/git-commit                # {repository, message, stage_all?}; staged content only unless stage_all was confirmed
           POST /api/worktrees/:sid/git-fetch|git-pull        # {repository}; pull is fast-forward-only
           POST /api/worktrees/:sid/git-push                  # {repository, set_upstream?}; set_upstream publishes the current named branch
           GET  /api/worktrees/:sid/log?limit=…&skip=…        # history; each commit carries its `parents` (graph lanes)
           GET  /api/worktrees/:sid/show/:sha                 # commit detail + changed files
           GET  /api/worktrees/:sid/search?q=…&regex=&case=&word=   # filename + content search (git grep; regex=PCRE)
Ports      GET  /api/sessions/:id/ports       # detected listeners for the session pid tree (platform-specific — §9)
Proxy      ALL  /proxy/:sid/:port/*           # tier-2 HTTP reverse proxy, WS upgrade passthrough
```
