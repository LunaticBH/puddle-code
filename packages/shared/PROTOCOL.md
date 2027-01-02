# Puddle communication protocol

`@puddle/shared` is the protocol package: the zod schemas in `src/` are the
single, executable description of every REST shape and WebSocket message
exchanged between the `puddle` CLI (and the UI it serves) and `puddled`. There
is deliberately no prose copy of the schema — prose copies drift. This file
only defines how the protocol is versioned. See [SPEC §6](../../docs/spec/connections/compatibility.md) for the handshake and [the runtime protocol](RUNTIME_PROTOCOL.md) for private owner IPC.

## Two version numbers

- **App version** — the npm/tarball semver. Says nothing about compatibility.
- **Protocol version** — `PROTOCOL_VERSION = {major, minor}` in
  `src/protocol.ts`, reported by `GET /api/version`. This is the
  compatibility contract.

## The rule

**Same `major` ⇒ compatible, in both directions.** Everything within a major
is additive-only. When the CLI's handshake finds an older daemon `major`, it
requires explicit approval before updating it; a newer daemon tells the user
to update the CLI. There are no compatibility shims: old majors are not served.

## When you change a schema in this package

| Change                                                       | Action                      |
| ------------------------------------------------------------ | --------------------------- |
| New endpoint, new WS message type                            | bump `minor`                |
| New **optional** request/response field                      | bump `minor`                |
| New enum value that peers may safely ignore                  | bump `minor`                |
| Removing or renaming an endpoint, field, or WS message       | bump `major`, reset `minor` |
| Changing a field's type, or the meaning of an existing value | bump `major`, reset `minor` |
| Changing auth, the token flow, or the WS handshake           | bump `major`, reset `minor` |
| Comment/doc-only edits, refactors with identical wire shapes | no bump                     |

Bump the constant **in the same commit** as the schema change, update the
current-version assertion in `test/api.test.ts`, and note the bump in
`CHANGELOG.md`.

## Wire rules that keep additive changes safe

Application feature gates use a fixed introduction version, separately from the
current client/daemon major compatibility check (`supportsApplicationFeature`).
A later compatible major starts at minor zero and retains previously introduced
controls; comparing its minor against a previous major's feature floor would hide
them. This helper grants no authority and never bypasses the application handshake.
Its introduction changes no wire shape or protocol version.

1. Receivers **ignore unknown WS message types** (an unrecognised `t` is
   dropped, not an error).
2. Receivers **tolerate unknown JSON fields** — schemas use loose objects
   wherever extension is expected.
3. A newer client on an older daemon **feature-detects** against the daemon's
   `minor` and hides what the daemon cannot do; it must not fail.

## Remote transport

`REMOTE_PROTOCOL_VERSION = 5` versions the separate service/connector/browser
contract in `src/remote/`. Its strict envelopes and Noise prologue require an
exact match; incompatible peers fail closed. Its introduction did not change
daemon protocol 18.0. Turning the existing server WS union into an equivalent
zod schema did not change that wire contract. Protocol 18.1 adds local/SSH
`/frontend/remote` administration; it does not change the remote envelope or
host-authority semantics. Older connector builds are capability-detected before
the frontend invokes their administrative commands.

Breaking changes to daemon operations exposed by the remote allowlist also
require a remote protocol bump: an unchanged envelope does not make changed
application messages compatible with a previously deployed browser build.

## Change history

Read the range relevant to the feature. Add future changes to the newest range or start a new file for a new major. Use [the source constant](src/protocol.ts) for the current version.

- [This fork's changes, newest first](protocol/fork.md)
- [28.35–28.46 · project catalogue, SSH and frontend transport](protocol/28-35.md)
- [28.21–28.34 · huddle authoring, admission and inspection](protocol/28-21.md)
- [28.10–28.20 · recovery, history and feedback](protocol/28-10.md)
- [28.5–28.9 · readouts, triggers and agent operations](protocol/28-05.md)
- [27.0–28.4 · huddle placements and editing](protocol/27.md)
- [26.x · desktop windows, execution and remote maintenance](protocol/26.md)
- [25.4–25.20 · widgets, host updates and removal](protocol/25-04.md)
- [19.0–25.3 and earlier remote contracts](protocol/earlier.md)
- [Changes without a protocol bump](protocol/non-bumps.md)

## This fork

This fork keeps a second counter beside `PROTOCOL_VERSION`, so the official
rules above stay official's. The design is
`docs/roadmap/fork-protocol-counter.md`.

- The application minor means official features only. A merge takes
  official's minor unchanged and never adds a gap rule.
- A fork-only wire change bumps `FORK_PROTOCOL_VERSION`
  (`src/fork/protocol.ts`), never `PROTOCOL_VERSION`, and adds an entry to
  [protocol/fork.md](protocol/fork.md). Its floor is `{ fork: n }`, gated
  with `supportsForkFeature`, and listed in `src/fork/floors.ts`.
- Daemons report the counter as the optional `protocol.fork`. The `PROTOCOL`
  file, `--version` lines, stage receipts, update approval and the `frontend`
  of host update commands stay application only.
- Raw comparisons: a reader that feeds a gate parses a version reply through
  `readPeerVersion`. Only identity checks, the connector relay and host
  inspection read it raw. A merge that brings an official version reader
  routes it through `readPeerVersion`, or puts it on the raw allow-list of
  `test/fork-protocol-floors.test.ts` when it only compares identity. Never
  compare a raw `minor` with a literal of 37 or above. An official gate given
  a peer nobody normalised refuses floors from 28.37 on.
- The one-time drop from 28.120 to 28.46, and how to read older fork entries,
  are recorded in [protocol/fork.md](protocol/fork.md).
