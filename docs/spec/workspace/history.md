# Conversation history (fork)

Fork addition to SPEC §11 (profiles and projects). The [specification](../../../SPEC.md) holds the base contract.

A profile's conversations live in its own folder (memory and history M4 and M5). Agent transcripts
sit in its transcript store, `profiles/<id>/sessions/`. Imported Claude app chats sit in its archive,
`profiles/<id>/history/claude-app/`: the manifest, one chat file per chat, recovered artifacts and
one report per import under `reports/`. A chat title longer than 1,000 characters is cut in the
front matter, the heading, the list and the header, marked as cut, and kept whole in the chat file
under `## Full title`. An upload is staged under `history/imports/<id>/` and the
staging is removed when its import ends, whatever the ending. A staged import whose upload has
staged no byte for six hours expires and its folder goes with the next sweep. The bound is idle
time, refreshed by every chunk, so an upload that streams for longer is never expired. The archive
list's sweep of staging a crash left is held as one of the profile's reads, so profile deletion
waits for it, and no sweep removes the folder of an import that exists when it comes to it. Every folder is mode 0700 and a link
at any level is refused.

- **Imports (28.87).** Local and SSH only, through the routes in §6. An import writes its manifest
  every 1,000 changed chats or 256 MiB written, and names each chat in `manifest.pending` before it
  commits the chat's file, so an import that ends early loses at most one batch from the manifest
  and the next list or import reads those chats again. A chat whose line cannot be appended is
  still written, and the manifest is written right after it. Something other than a regular file
  at `manifest.pending` is never written to or deleted: every chat is read again, and once a
  manifest write records them it is kept beside as `manifest.pending.unsafe-<yyyymmdd>-<n>`. An
  import that finds it does this before writing any chat, and one that meets it later ends with
  `history_path_unsafe` at that chat. The daemon builds its history
  workers and import coordinator once at startup and starts nothing then: no thread, timer or
  folder until an upload arrives. Each history worker is a child process of the daemon, started
  hidden (`windowsHide`) and not detached, with the daemon's Node, no `NODE_OPTIONS`, a private IPC
  channel and the same limits a worker thread had (256 MiB of old space, a young generation
  rounded to the same heap limit, and the same stack depth). A worker loads each task's code and
  contract only when a request first names it. `better-sqlite3` and the entry's own imports
  still load at every start. Its environment sets `NODE_COMPILE_CACHE` to `cache/history-worker/<key>` under the
  home, where the key names the worker entry and the Node binary, so a later start reuses the
  compiled bundle. Node checks that cache against the source, and a worker writes it when it
  ends. A folder that cannot be written only loses the cache. The daemon removes the other
  builds' folders in the background when it starts. A worker is never a thread: stopping a
  thread inside native code or partway through garbage collection could crash the whole daemon
  (exit 0xC0000005 on Windows) or never return, and killing a process cannot touch the daemon's
  heap. A worker that does not honour its close by the deadline is killed (`SIGKILL`,
  TerminateProcess on Windows), even inside a SQLite statement. The worker treats a lost channel,
  `SIGTERM` and `SIGINT` as a close: its task stops at the next safe boundary and its index is
  closed. On Windows a worker sits in libuv's kill-on-close job and ends with the daemon. On POSIX
  a worker that is not stuck ends when its channel closes, and systemd and launchd end a stuck one
  when they stop the service. Left as a limit: on a `nohup` host, a worker stuck in one statement
  when puddled alone is killed runs on until that statement ends. A worker over its heap limit
  aborts, which on Linux can write a core dump where the host keeps them. Its stderr is kept as
  a 4 KiB tail to tell that end apart and is never logged. At most two history workers live at
  once across every profile (`HISTORY_WORKER_THREADS`): another profile's request waits for one
  inside its bounded queue and the read's two second wait, and an idle worker of another profile
  closes early to make room. A running task is never ended for it. An import may hold at most one
  of the two workers, so another profile's list or page always finds one: while one profile
  imports, a second profile's import waits for a worker and shows phase `reading`. One import per profile runs at a time. A host maintenance pause
  stops new uploads, ends running uploads at once and running imports at their next message or
  write, and waits for their staging to go, in the first pause phase beside request admission.
  A cancel, a pause, shutdown and profile deletion all stop an import inside the chat being
  written: the chat's temp file is removed and the chat is not written, so the next import writes
  it. The worst case is one message read and one render write, then the temp file and staging
  removal (a pause inside a 200 MiB chat settled in about 0.3 seconds in the test). Profile deletion
  starts the worker's drain with the cancel, so a worker that does not stop is killed at the
  20 second deadline, the last resort.
  Only the update pause includes imports: release collection's pause leaves them running.
  Shutdown starts closing imports and every history worker as it closes request admission, and
  waits for them only just before admission drains: the runtime launcher has closed by then, and
  application writers are released after.
- **Reading (28.88).** Local and SSH only, through the archive routes in §6. The chat list and an
  offsets rebuild run in the profile's history worker. A read waits at most two seconds for a
  worker an import holds, then answers `history_busy` and is withdrawn. Page, block and artifact
  reads run on the daemon's thread through one guarded text reader
  (`history/archive/text-reader.ts`): each folder from the profiles folder down and the file are
  checked with lstat, the real path must be the expected one, and the open handle must keep the
  same device and inode, so a symbolic link or junction anywhere is refused without naming a path
  (a hard link cannot be told from the file). Reads
  are 64 KiB chunks, at most 8 MiB a call. A message is found at its `.offsets` record and its
  marker line must match the record's number and uuid, and the record must end at the file's end
  or right before the next message's marker line, else the offsets are rebuilt once in the
  worker. An import that cannot write a chat's new offsets removes the old ones. Messages are split into parts by the writer's own fence rules only. The block route
  serves a fence's raw bytes and prose with the archive's escape removed line by line (decided
  from each line's start, read from the file only when the bytes in hand cut it), and the client joins ranges before decoding. Text inside JSON is cut at a
  character boundary. List, page and block reads hold request admission, so the update pause
  drains them. An artifact download streams after its request has returned, so it does not
  hold admission: it holds only its file, until it ends. Superseded copies are counted but never
  read. Each artifacts folder holds `.puddle-source`, the source digest of the chat version it was
  recovered from, and the chat's front matter says how many artifact files it has
  (`artifact_files`). An artifact is served only when the folder's mark matches the chat's digest,
  checked again once the file is open. A folder an import could not move or put back is refused
  with 409 `artifacts_held`, never served as the newer chat's, and is counted as `held` in the
  report. The unmarked folder of a chat written before archive format 2 is refused the same way
  until the next import writes it again. Nothing in it is removed: it keeps its name, a superseded name, or an aside name that
  the end of the import or the next import's start puts back. The next import writes the chat's
  artifacts again even when the chat is unchanged.
- **Search index (M8b).** A cache of the transcripts' and the archive's text in
  `profiles/<id>/history/index/index.sqlite`, kept by the profile's history worker. A worker
  killed mid-slice leaves its rollback journal: SQLite rolls back a hot one at the next open, and
  that open removes one whose header is still zero under SQLite's exclusive lock, so a slice that
  did not commit never shows and a closed index leaves only its file. It is built only
  inside a demand window: a demand (the search of M9) opens one for 120 seconds, or moves the end
  of the open one, and nothing else starts index work. The daemon builds the index service at
  startup and starts nothing then: no thread, timer or folder until the first demand, and none for
  a profile that does not exist or is being deleted. A window's pass opens the index, hands it the
  catalogue's chat sources in pages read on the daemon's thread, checks the transcripts of the 64
  placements most recently active in the last 24 hours, hands it the archive's chats, then catches
  up whatever still waits, newest first. Every file check runs in the worker. The first window
  after the daemon starts checks every source once; later ones check only conversations whose
  catalogue updated time moved and those recent placements, so a line written a few seconds before
  a search is found by it although the catalogue lags behind. A demand in an open window starts
  another pass when the last one began at least 10 seconds before. An agent's demand starts one
  only when no pass runs or waits and the last began at least 60 seconds before. The work goes one slice at a
  time (at most 4,096 lines or 8 MiB), the next sent only after the last settled, so a read queued
  for the same worker waits for at most the slice already running, and another profile's read
  finds a worker within one slice. A slice queued behind a running import waits without failing.
  When the window closes, the running slice finishes, the index is closed and the worker given
  up, so nothing is left: a later window resumes each source where it stopped. Its coverage is
  counts and fixed words only (sources known and caught up, whether it is building, and why it
  stopped: caught up, window closed, index full at 2 GiB, storage floor, paused). A host update
  pause cancels the running slice, after the imports in the same pause phase. Its drain then waits
  for each worker that may hold the index to finish its other work (an import the pause cancels, a
  read the pause awaits) and end, which closes the file, so no index file is open through the
  pause. The drain's deadline bounds that wait, and the release starts nothing. Release collection's pause leaves a build running. Shutdown begins ending every
  window beside the imports' close, and waits for it just before admission drains.
- **Past-chat search (M9a, application 28.89).** `GET /api/profiles/:id/history/search` (§6) is
  local/SSH only, like the archive. A search first asks for a window. With none open and none
  possible (paused, closing, the profile being deleted) it answers 503 `history_busy` and the
  worker is never asked, so the index is never opened outside a window. Every index statement and
  every file read runs in the worker: the expression comes from the index's own tokenizer (a TEMP
  FTS5 table read back through `fts5vocab`), so no fold of Puddle's own ever disagrees with what
  was indexed, and every word typed is a quoted phrase, never query syntax. A last token of four
  characters or more is probed twice, as the whole word and then by its first three characters,
  which the prefix index serves, and each kept row is then checked against the strict prefix. No
  vocabulary of the index is read: that reads every document of each word it lists. FTS5's own
  AND walks its terms' lists until they meet in a row, out of reach of the clock, so it runs only
  when one term is in at most 10,000 rows (each term is counted first, up to that bound).
  Otherwise each term is read alone inside rowid windows, newest first, with the window's bounds
  bound as integers (FTS5 ignores a rowid bound bound as a REAL). `bm25` runs only on a match set
  the probe saw end at 20,000 rows or fewer, never after windows. The clock is looked at every 64
  rows of every probe statement. Every hit is read back from its
  place and checked again on a TEMP table before it is shown. A line that no longer holds the text
  marks its source for a fresh read, and the search asks for a pass at once. The daemon's thread
  only admits (two handed to the worker per profile, eight waiting), reads the project's
  conversation ids and chooses each chat's placement in one statement. The `history-index` event
  carries the same coverage to local and SSH subscribers, at most once a second while a pass runs
  and always when a window ends. A host update pause refuses new searches, answers waiting ones
  503 and drains running ones before the index's own pause. Shutdown closes searches beside the
  index's windows.
- **Past-chat links (M9b, application 28.90).** `GET /api/profiles/:id/history/resolve` and
  `GET /api/profiles/:id/history/conversations/:agent/:ref/transcript` (§6) are local/SSH only, like
  search. A resolve reads its own database on the daemon's thread and reads the index only through
  the worker's `history-index-lookup`, inside a demand window. It never sends index slices of its
  own: `HistoryIndexService.prioritise` asks the window's builder to catch that one source up
  before the pass's next slice, with the pass's sweep and accounts, so a resolve never marks a
  source gone or overwrites the recorded accounts. A priority served with no pass running is not a
  build: the coverage keeps the building flag and stop reason the last pass left, through a
  window end too. A lookup that finds every line of the record
  positively changed marks the source reset, and the priority rebuilds it, so a rewritten
  transcript resolves on the first click. Resolves take their own slots (one running, four
  waiting), never a search's. The conversation page locates its file with the index's strict
  checks, on the daemon's thread with asynchronous calls only, and needs no worker. Both join the
  search service's pause, close and profile deletion: a deleted profile's resolves end with
  `host_maintenance`, a pause's with `history_busy`.
- **Agent past-chat search (M12b, application 28.93).** The two `/agent-history` routes (§6)
  run in the search service's agent lane (`history/agent/`), so an agent never slows the owner.
  Each agent operation (a search, or a whole context call) holds one agent slot per profile, one
  running and three waiting (`AGENT_LANE`), never a slot of the owner's search or resolve. Agent
  work goes to the worker only when no owner search of the profile waits unstarted and no owner
  resolve is in flight (`AgentGate`, no timer of its own). An owner search or resolve that arrives
  sends a queued agent search back to the gate, keeping its clock, and cancels a started one at its
  next check. Every wait has the owner's 2 s clock and answers 503 `history_busy` past it. Agent
  demands open or extend the window, and start a pass only when none runs or waits and the last
  began at least 60 seconds before (S9 as amended by F1). An agent search, and a context call on a
  chat link the catalogue holds, first waits up to 5 seconds for a pass that runs or waits, holding
  no slot. A pause, shutdown, profile deletion or the request's end ends the wait at once with its
  usual answer. An agent's cursor lookup never prioritises a source, so a record still not indexed
  after that wait is `history_link_gone`. Context pages use transcript slots of their own (two running,
  eight waiting) and archive pages wait at the gate first, since an offsets rebuild may use the
  worker. A search reads every chat and archive of the profile and leaves out the conversation the
  caller's runtime holds now from its hits and from its coverage counts. It returns up to ten conversations with three excerpts each and a
  link built only by `formatHistoryLink`, and drops whole hits from the end to stay within 64 KiB
  (`trimmed`). A context read shows only user and assistant text, at most 20 messages and 20 KiB of
  escaped text shared smallest first, never tool input or output, thinking, commands, attachments
  or images. The request limits (`agent/limits.ts`), keyed by runtime so a rotation keeps them, are
  30 requests a minute per grant, 60 per profile and two running per grant, computed from stored
  times at request time over at most 1,024 entries, with no timer. A pause, shutdown or profile
  deletion ends agent work as it ends the owner's.
- **Continue builder (M15a, no wire change).** The agent-neutral `history/continue/` lays out a
  continued chat's record in a folder its caller made, as the history worker task
  `continue-build`. Nothing reaches it yet: M16 adds the route. It streams the chat file once,
  64 KiB at a time, through the archive's own line classifier, and never through the page reader.
  It reads the whole artifact table and the recovered contents' notes, and applies the held rule
  of the archive's reads. Every file is created exclusively, with no temporary file and no rename,
  and synced before it is closed. In order: the seed files the caller gives (at most 8, 64 KiB each,
  `history/CONTINUE.md` among them), `artifacts/INDEX.md` from the caller's header, then
  `history/transcript.md` (the archive file byte for byte), the parts
  `history/parts/part-0001.md` and on, `history/OUTLINE.md` and `OUTLINE-2.md` and on,
  `history/artifacts.md` and `artifacts-2.md` and on, and each recovered artifact's copy under
  `artifacts/` with one `INDEX.md` row, all written as the stream goes. Then `history/progress.md`,
  a sync of every folder written to (opened with `'r+'` on Windows, a refused flush skipped), and
  last `history/source.json`. That file, complete and valid, is the only completion mark: a folder
  without it is never used. The builder removes nothing, even after a failure. A part starts at a
  message boundary and holds at most 60,000 bytes and 1,500 lines, and no line in a part or an
  outline file passes 1,000 code points (a longer line is split, each piece but the last ending in
  ` ↩`). Parts hold no thinking and cut attachments, tool calls, tool results and unknown blocks
  with a line naming the message. Tokens are an estimate (ASCII bytes over four, one for each
  other code point) and bind nothing. The task `continue-estimate` runs the same planner with no
  writes and a 2 second clock, and answers `complete: false` with what it counted when the clock
  ends first. Errors: `history_continue_exists` (`history/` or a given path exists),
  `history_continue_storage_full`, `history_continue_cancelled`, `history_continue_seed_invalid`
  with the seed's `part` and a reason (`seed_path`, `seed_size`, `seed_text`, `seed_duplicate`,
  `seed_owned`, `seed_required`, `seed_parent`, `index_header`), `history_path_unsafe` (a link or
  junction, a folder not given at its real path, or `path_too_long`), `history_archive_changed` (the chat or its artifacts folder
  changed or is malformed), `history_archive_newer` and `history_unavailable` with reason `io`. No
  error carries a path, a title or chat text, and the builder logs nothing.
- **Continue preflight (M16b, application 28.95).** `GET .../archive/:uuid/continue/preflight`
  (§6) refuses only for the profile, the chat id, the query, the account (unknown, or of another
  profile), an agent without a continue seed and a chat it cannot read. Every later field is read,
  or `{ state: 'unknown', reason }`: a check that failed, timed out or was stopped is never `ok`,
  never `trusted` and never zero. The manifest is read on the daemon's thread for one record only,
  never while an import runs. No read of it starts after 500 ms, and the handle is closed once the
  read in flight then ends. The archive page route makes the same lookup for its header's
  `account_id` on each chat not yet cached, and again after any manifest rewrite. Known limit: a
  read that stalls past Windows' rename retry of about 1.5 s makes a concurrent reconcile of the
  archive list or the index answer busy for its manifest write. The reconcile then answers from
  what it read and writes again on the next read, and a rebuild answers a retryable
  `history_busy`. Imports are not met, since an import is busy from its upload's start. The launch
  check runs without recording
  the login answer and its refusal is sent as code, status and `login` only, never its message.
  Folder trust is the account's own outlook for the chat projects root. The room is twice the chat
  file, the recovered artifact files and 64 MiB against the root's volume. A root the start would
  refuse (a refused setting, or a root inside the Puddle home, an account folder or a `.claude`
  folder, the same place rule chat project creation applies) answers room and folder trust
  `unknown` `root_invalid`. No timer, no write.
  `running` is true while a continue of the profile is reserved or running (28.96).
- **Continue operation (M16c and M16d, application 28.96).** `POST .../archive/:uuid/continue`
  checks the profile, the chat, the account, the name, the root, the room, the launch and the
  exclusion with imports, with no write, and answers 202. The work then runs in the daemon in the
  steps `checking`, `building`, `registering`, `recording`, `starting` and `removing`. Registering
  the chat project is the only commit point: before it a cancel or a failure removes the folder,
  after it `DELETE` answers 409 `history_continue_committed`. The manifest's `continued` record is
  a cache, so a failed record still ends `done`. A continue and an import of one profile never run
  together, each refusing the other with 409. The state is in memory only, one current operation
  and the last ended one per profile. While building it carries `progress` `{bytes_read,
bytes_total, parts}`. A folder the operation could not remove is `folder_left`, and a later start
  at that path answers 409 `chat_folder_exists` with `leftover: true` when the folder holds the
  `/history/` exclude mark. A path a repository row already names answers 409 `repo_exists`. Every
  end other than `done` passes through `removing`. `GET /api/projects/:id/continued` reads the
  chat project's own `history/source.json`, so it holds after a restart. The build takes the long
  history worker slot. A pause, a shutdown or a profile's deletion cancels a continue that has not
  committed and bounds its removal at 8 s. Known limit: a start still in flight when a host update
  pauses can make that update miss its drain deadline.
- **Deleting a profile.** The deletion removes the transcript store and the archive with the rest of
  the profile folder, so a profile holding either is refused with 409 `profile_has_history` until
  the owner confirms with `history=delete`. Settings shows the counts in one line in the same
  dialog. With the confirmation the daemon ends the profile's archive reads (new ones answer 503
  `host_maintenance`, a read waiting for the worker is withdrawn, artifact downloads are ended
  and their files closed, and reads in flight are awaited), ends its searches the same way,
  ends the search index's window
  (its running slice is cancelled and no demand opens another until the deletion ends), cancels
  the profile's import and waits for it, drains the profile's history worker, which closes the
  index file, then deletes the rows and the folder. A
  history import that is staged, uploading or running counts as history too (`importing`), and
  no upload can start while the counts are read. The folder is first renamed to its sibling
  `profiles/.deleting-<16 hex>-<id>`, one atomic step that makes no new folder, so a full disk does
  not stop a deletion meant to free space. When the rename fails (on Windows, a file held open in
  it) the deletion is refused with 409 `profile_folder_busy`, or 507 `storage_full` for a full disk,
  and nothing has changed. When the row deletion fails after the move, the folder is put back. If
  that fails too, the reply is 500 `profile_folder_stranded` with the profile still there, and the
  next profile deletion puts the folder back before it counts anything. On Windows
  the conversation catalogue's watchers are paused for the rename and the row deletion. Then the
  rows go, then the renamed folder is removed by a bounded asynchronous walk with retries, so the
  daemon keeps answering. Shutdown and a host update pause stop the walk, so their drain is never
  held by it, while release collection's routine pause does not. Deletions run their steps up to
  the row deletion one at a time. Files that stay make the reply 200 `{files_left: true}`, which the
  dialog says in plain words. The leftover is never listed or counted as a profile. The next
  profile deletion removes up to 16 earlier leftovers of deleted profiles, and a host purge counts and deletes them
  with `profiles/`. There is no work at boot. The counts are cheap: the
  catalogue's row count, or at 0 a bounded walk of the transcript store, and the manifest header's
  chat count, or, when it is missing, unreadable or 0 or an ended import left `manifest.pending`
  beside it, a bounded count of chat file names. A walk that stops at its bound makes the
  counts a floor, and the message and the dialog say "at least". A FIFO or other special file
  where the manifest goes is never opened, nor is a link or other entry where the archive folder
  goes: the archive counts as at least one chat, as a floor,
  so the deletion still asks, and so does a manifest that is there but would not open. Every
  archive file read by name (the manifest, offsets, chat files, front matter and reports) has its
  type checked before the open and again on the handle. Only its type makes a file unsafe: a
  passing fault on opening it (`EACCES`, `EMFILE`, a sharing violation on Windows) fails that read,
  so a healthy manifest is never set aside as corrupt and rebuilt.
- **Purging a host.** The purge review names how many agent conversations and archived Claude app
  chats the purge deletes, counted from the profile folders' files without opening the database.
  Only a 28.87 host is asked. The counts say "at least" when more than 256 profile folders were
  there or a profile's walk stopped at its bound. A profile deletion's leftover folder is counted
  too, never as a profile. The deletion itself is the purge's existing deletion of `profiles/`.
- **Browser (M7).** Code in `web/features/past-chats/archive/`. On a local or SSH host with
  application 28.88 the dashboard's Projects header shows a "Claude app chats" action that opens `/archive`, and
  `/archive/:uuid` opens one chat read-only. Both routes are lazy, live inside the shell and are
  hidden on a remote transport. The import entry is the archive page's Import button, which also
  needs 28.87. The list shows the daemon's order and pages of 200 rows and is never sorted again in
  the browser. At most three pages are held, so the DOM stays bounded at any length. The title
  filter is sent as `q` 250 ms after typing stops, an earlier request is aborted, and the line says
  how many chats match beside the total. A rebuilt manifest is said in one line. The list reloads
  on `history-changed` only while the page is mounted, and a 503 shows one plain line with Retry.
  The import dialog opens at once, before the account list answers, and asks for one of the
  profile's accounts (empty and required) and the export's parts. It sends one multipart upload
  with `account_id` first and every part after it, shows upload progress, then one progress line
  from `history-import` events, and the report in plain words: counts, warnings, artifacts, and
  skipped or unread chats grouped by reason with a count and one sentence a reason, saying when a
  list was cut. Every refusal code has its own sentence. A lost reply, or any failure that is not a
  refusal the host sent (a cut or malformed 202 body included), is followed by one `GET` of the
  profile's imports, never a second upload. That look follows a running import, or an import that
  ended since the upload began. An import that had already ended before the upload is never shown
  as its result, and when no earlier look said which import ended last, the dialog says it cannot
  tell. Closing the dialog, leaving the page or reloading never cancels an import, only Cancel does
  (one `DELETE`). Cancel during the upload aborts it and says "Checking with the host" until the
  look answers: "Nothing was imported" only when the look finds no new import, a running import
  for the same account gets the one `DELETE`, and a failed look says Puddle could not confirm and
  offers Look again. A reload during an upload
  ends that upload in the browser, and the dialog then shows what the daemon holds. Nothing polls:
  the dialog listens to events only while it is mounted or an upload is in flight. The viewer
  pages forward with `from` and back with `before`, keeps at most 600 messages in the DOM and
  holds the reading position when a page is added or dropped. A message number in router state
  (never the URL) opens the chat at that message, once, and gives it the chat reveal's highlight
  (§8, "Chat reveal"). Try again and a read after a changed chat do not highlight it again. A number past the chat's end (a reference
  from before a re-import made the chat shorter) opens its last page and says so below the
  messages, and "This chat has no messages" is said only for a chat of none. Retry after a failed
  open asks again for the message the open asked for. Prose renders through the chat's Markdown
  with raw HTML, images and non-http links off, and with Mermaid and maths kept as their source
  in a code block, never drawn or typeset. Thinking, tool calls, tool results and other parts
  start closed in a disclosure. A cut part says how much it shows and offers Show all, which reads
  the rest in ranges of at most 256 KiB, joins the bytes and decodes them once, can be cancelled
  and stops on unmount. Every range must carry the `x-puddle-part` kind of the part it was asked
  for, or the read stops and offers to reload the chat, so ranges of two versions of a chat file
  are never joined. While a chat is open the viewer listens for `history-changed` for its profile:
  then Show all and downloads read no further range, and a line offers Reload. A plain part above
  8 MiB, or a prose part above 1 MiB, is shown to that cap with a line saying so and a download of
  the whole part. Prose is rendered a piece of about 16 KiB a frame, split only at blank lines
  outside fences, with a line counting the pieces while any remain, and a long plain part is laid
  out in runs of 400 lines the browser skips while off screen, so Show all causes no long task. A
  failed download or link open says so in a line, with Retry beside a download. A message with
  further parts offers "Show more of this message".
  The links and artifacts table sits in a closed disclosure. Links open through the shared link
  opener only for http and https, recovered artifacts download, and 409 `artifacts_held` says the
  files are held and offers Import. A chat that changed under the reader is loaded again once,
  then the page says so. A desktop host window that reloads on an archive route stays there with
  no toast, and a project or pane window returns to its project (§8, "Renderer-only routes").
  An app restart opens the dashboard, because the desktop's persisted route format knows
  only `/`, projects and settings.
- **Search (M11).** Code in `web/features/past-chats/search/`. On a local or SSH host with
  application 28.89 the archive page's field gains a Titles and Messages choice (M11a). It is
  hidden on a remote transport and on an older host, where the page is M7's. Titles is M7's title
  filter, unchanged. Messages searches the archive's messages (`scope=archive`) and asks the
  list nothing: the header counts the archive's chats only, a `history-changed` is kept for the
  return to Titles, and Titles returns to its scroll place. Over an empty archive the page is
  M7's empty page in either mode and its list reloads on `history-changed`, so an import shows
  its chats and a kept message search continues. One framework-free controller per
  view (`HistorySearch`) sends nothing under 2 or over 200 characters, waits 250 ms after
  typing, aborts the request it replaces and sends one random 22-character `client` key with
  each of its requests. It searches at once when Messages is chosen, on Retry, once per typed
  query when an index finish (`history-index`, `building` false, `stopped` `caught_up`) arrives
  after a reply that was incomplete by its own counts (a source waiting, `partial`, or nothing
  known before the index finished looking), and on `history-changed` for scope `all` or
  `archive` only. Nothing polls. The reply is parsed strictly. One live line says
  "Searching…", the result or the failure with Retry where it helps, then notes and a coverage
  line in the profile's words ("Still reading past chats: 1,000 of 1,240 searchable."), and
  "No messages match." only when the search looked at everything it could. After the socket
  drops, the coverage line adds that it may be out of date until the owner types or clicks
  Retry. Snippets are text and `<mark>` only. Arrow keys move an active hit, Enter opens it,
  Escape clears it. A session hit opens its chat at the entry (M10a), an archive hit opens the
  archived chat at its message, and a conversation hit needs 28.90 (M10b), else it says the
  host needs a newer Puddle. Opening a hit keeps the search text on the archive page's own
  history entry, so Back returns to the same search (never a title filter, as in M7). On the
  same hosts the chat project home's field (M11b) keeps its title filter in the keystroke's own
  render and, from 2 characters, adds a muted "In messages" heading under the title rows (or "No
  chat title matches.") with that project's message matches (`scope=chats` and `project`), whose
  coverage line uses the project's words ("Still indexing."). A project with no live chats has
  no field, so no message search: its hook holds no controller. Arrow keys move an active hit,
  Enter opens it, Escape clears the hit first and the field second. The field names the results
  list and the active hit (`aria-controls`, `aria-activedescendant`) only while they show. On
  the same hosts, with a profile selected, the palette offers "Search past chats" (M11b), which
  needs no project and switches the palette to a third mode in place, as "Open path" does: its
  input reads "Search past chats…" and searches every chat and archived chat of the profile
  (`scope=all`, the profile's coverage words), showing message hits only under a group named
  "Past chat messages" inside cmdk's listbox, with no "Nothing matches.". The palette holds a
  controller only while it is open in this mode, so the command list and a closed palette hold
  none. Arrow keys and the pointer move the active hit, which takes the menu's action fill with
  its role and date in the fill's own ink (as a palette row's icon) and scrolls into view inside
  the list. The palette underlines a hit's matched words in the text's colour as well as giving
  them the selection fill, which barely shows on the menu or the action fill. Enter or a click
  blurs the input, closes the palette and opens the hit. Escape in search or path mode returns to the command list with an empty input
  (the dialog's `onEscapeKeyDown`, which Radix runs before the input sees the key), and Escape in
  the command list closes the palette. Escape while a path is opening closes the palette, and
  that path's late answer neither closes nor marks a palette opened after it. In search mode the
  input's `aria-activedescendant` names the active hit and is absent while none is active (cmdk
  renders its own value after the input's props, so the palette writes the attribute after each
  commit that changes the active hit). cmdk keeps the input's `aria-controls`, which names its
  list, and the attribute in the command list and path mode. Hits open
  as on the archive page: a conversation or archive hit chosen in a desktop project or pane
  window opens in that window (M10b's renderer-only routes).

## Links to past chats in terminals

Extends SPEC §7.

- **Links to past chats** (memory and history M10e, no wire shape): workspace terminals link the two forms that chat prose links (§8), found by the same finder (`past-chats/links/find.ts`), while the host offers the links feature. The provider (`terminal/links/puddle-links.ts`) is registered once per xterm and reads its handler on each hover and click, so links that turn on later need no new terminal. A plain click opens a link and the pointer changes on hover, as for URLs. Only soft-wrapped rows are joined. A link whose run of link characters (the link and any trailing `.`, `:`, `?`, `=` or `-` the finder leaves out) ends its row within nine cells of the right edge while the next row is a hard line starting with a link character is not linked, nor is a shorter link that starts where a longer one starts, so a link the agent's own screen hard-wraps is never linked and a link is never opened short. One opener for every terminal, owned by the workspace, asks `GET /api/profiles/:id/history/resolve` once per click and says what happened in one toast that replaces the last: "Looking for that message…" (kept until the reply), "Puddle is busy with its history. Click the link again in a moment." (503 `history_busy`), "That chat cannot be read just now." (503 `history_unavailable`), "Puddle cannot find that message in the chat now." with the action "Open the conversation" (only for `moved`), and "Puddle could not look up that link." (anything else). A link for another profile says "This link is for another profile, so it was not opened." and asks nothing. A target navigates as a link in chat prose does. Nothing retries or polls, and a second click on the link being looked up asks nothing. A reply after the location moved on, other than to the clicked terminal's own session route, navigates nothing and dismisses the toast, and the workspace going aborts the request and dismisses it. A toast that was dismissed, or that the toaster closed by itself, is never shown again under its id, so a link clicked while another is looked up, or just as a toast closes, keeps its own toast. Login, home and remote phone terminals offer no such link, and neither do Ripple, rich-output overlays or OSC 8.
