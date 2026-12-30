# Huddle history and retained evidence

[Back to SPEC](../../../../SPEC.md)

Application 28.12 adds a bounded recorded-owner catalogue and retained history
under huddle session `/history/owners` and `/history/retained` POST routes. Catalogue
requests page newest-first by recorded creation time plus runtime id; replies are
labelled `recorded-bindings`. Retained requests name the exact runtime/incarnation,
collection/cursor and execution parent and return `retained-ledger`, read time and
the existing public history projection. They require current profile/placement
authority and matching immutable binding, private launch and ledger identities,
but no installed/connected owner or project source. A supporting daemon is still
required. No execution outcome changes and no adoption, provider call or readout
reconciliation occurs. Private inputs, operation targets and launch evidence stay
private. Old live-history behavior remains available.

The shared read snapshot never opens the original database with SQLite or creates
missing runtime directories. Checkpointed ledgers use bounded read-only in-memory
copies; stable main/WAL pairs use private scratch and a read transaction, regenerating
only the copy's shared-memory index. Recheck file identity/size/timestamps around
copying and observation; changed or unsupported evidence fails without retry.
Limits are 128 MiB main and 256 MiB WAL. History reads share the revision workspace
queue (at most eight requests) and bound pages to 256 rows/1 MiB using actual SQL
byte lengths before returning text. Normal cleanup removes scratch; crash-orphaned
OS scratch and platform/resource measurements remain acceptance work.

CLI/MCP expose `history-owners`/`retained-history` and the corresponding underscored
tool names. Recorded views in the IDE show provenance/read time and explicit refresh,
with no polling or mutation/reconciliation controls. History remains reachable when
the owner stops; live views can navigate to recorded runtimes. Recorded pending,
running and unknown outcomes never establish current activity or completion.
No runtime/ledger or application database version changes accompany these reads.
Application 28.11 adds local/SSH `GET/PUT /api/huddle/:profile/definitions/:id/source`
for source-preserving authoring. A read returns `{document, files}` from one capture;
a save takes explicit project/worktree, `expected_digest` and
`edit: {file: 'huddle.json' | 'layout.json', content}`. Structural validation rejects
future/unknown JSON without reserializing text. Both save forms share repository
exclusion, authority/storage admission, digest comparison and final synchronous
source checks. Each publication changes one file; the response observes a new
capture and may fail after the write landed. Clients never retry or substitute a
new digest automatically. Source text is bounded to 256 KiB/file and 4 MiB/128 files;
JSON documents have no BOM, while script BOMs are retained. CLI `source`/`save-source`
and MCP `huddle_source`/`huddle_save_source` verify captured source against metadata
and its digest, and compare a save reply with the submitted text. None needs a
runtime or evaluates code. On supporting local/SSH hosts the IDE's shared editor
transport uses this capture for `huddle.json` and `layout.json`, including ordinary
source tabs. Private format-1 draft baselines retain host/profile/project/worktree/
huddle identity, the digest, and file/contract hashes in IndexedDB and optional
native buffer metadata; they contain no source text. Missing/invalid metadata
keeps the text but requires explicit source review before a guarded save. Window
transfers and arrangements treat differing baselines as differing drafts.
