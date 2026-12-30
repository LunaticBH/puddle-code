# Changes without a protocol bump

[Back to PROTOCOL](../PROTOCOL.md)

## Non-bumps worth recording

- **Host recovery diagnostics (2026-11-21)**: use the existing optional blocked
  `review` in authorised `status` replies requested with `include_recovery` or
  `adoption_nonce`. Reviews retain null fingerprint, `can_apply: false`, bounded
  string-code/target blockers and truncation counts; they grant no approval.
  No schema, field type, enum or request changes. Older clients accept the existing
  shape and older workers remain conservative. Frontend projection still strips
  private targets; offline ledger reads supply no live review. Application/runtime/
  remote versions are unchanged.

- **Huddle definition foundation (2026-11-08)**: new local document/component
  schemas and graph/binding validation are preparatory only. No existing REST,
  WS, runtime IPC, session-kind or saved-tab schema changes, and no huddle
  capability is advertised. Protocol versions remain unchanged until the
  corresponding application/runtime integration is implemented.

- **Phase 6 serving switch (2026-07-14)**: the CLI took over UI serving and
  the daemon's default port moved 7433 → 7434. Verified non-wire-affecting —
  no schema changed, ports are deployment configuration (the Host/Origin
  guard has always ignored them), and the `?host=`/`#token=` boot params are
  browser-side conventions that never reach the server. `PROTOCOL_VERSION`
  stayed 5.1.
- **SSH-attached daemon fallback (2026-08-13)**: the CLI now owns the daemon's
  process lifetime through an SSH exec channel when a host reaps detached
  `nohup` children. This changes bootstrap and transport lifecycle only; REST
  and WebSocket schemas, authentication, token flow, and the protocol
  handshake are unchanged. No protocol bump.
- **Public remote signup (2026-09-21)**: remove the deployment email allowlist
  and fix registration policy to the already supported open-signup behaviour.
  OAuth verification, cookies, host authority and all wire shapes are unchanged;
  remote protocol remains 2 and daemon/frontend protocol remains 19.0.
- **Follow-clone default (2026-09-30)**: repository registration now defaults
  to the already supported empty base-branch setting, and migration 023 resets
  existing saved defaults once. Explicit empty/non-empty values, PATCH omission,
  session requests and response shapes are unchanged. This changes the default
  policy, not the meaning of a supplied value; daemon/frontend remains 22.0 and
  remote protocol remains 3.
