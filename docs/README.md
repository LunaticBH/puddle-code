# Puddle documentation

Start with [Getting started](../README.md#getting-started) to open a local or SSH workspace. For a change to Puddle itself, read [AGENTS.md](../AGENTS.md) and the [UI brief](../HUMANS.md).

## Guides

- [Mobile access](guides/mobile-access.md) covers browser pairing, self-hosting and notifications.
- [Huddles](guides/huddle/README.md) covers visual workflows, components and recovery.
- [puddlang](guides/puddlang.md) explains how to script agent work in TypeScript.
- [Development and teardown](guides/development.md) covers the preview, source builds, installation and removal.

## Engineering

| Task | Start here |
| --- | --- |
| Locate a feature | [Repository map](engineering/map.md) |
| Check a behaviour or design decision | [Specification by topic](../SPEC.md) |
| Change a protocol | [Application](../packages/shared/PROTOCOL.md) · [Runtime](../packages/shared/RUNTIME_PROTOCOL.md) |
| Run checks | [Commands and test boundaries](engineering/development.md) · [Acceptance by feature](acceptance/README.md) |
| Prepare a release | [Release procedure](engineering/release.md) · [Unreleased changes](../CHANGELOG.md) · [Changelogs by minor version](changelogs/README.md) |

## Plans and history

The [roadmap](roadmap/README.md) lists proposed work. [Design history](history/README.md) preserves earlier decisions and implementation snapshots. Use the specification for current behaviour and the acceptance records for verification status.

## This fork

This repository is a fork of the official Puddle. Its additions live beside the official documents. The [upstream merge plan](roadmap/upstream-merge.md) says how official changes come in, and the [integration record](acceptance/integration.md) records each merge.

| Kind | Documents |
| --- | --- |
| Specification | [Host](spec/host/fork-host.md) · [Native Windows hosts](spec/host/windows-native.md) · [Shut down](spec/host/shutdown.md) · [Data model](spec/host/fork-data.md) · [Adapters and accounts](spec/sessions/fork-adapters.md) · [Chat](spec/sessions/chat.md) · [API](spec/connections/fork-api.md) · [Huddles](spec/huddle/execution/fork-huddle.md) · [Clients](spec/clients/fork-clients.md) · [Workspace](spec/workspace/fork-workspace.md) · [Conversation history](spec/workspace/history.md) |
| Engineering | [Chat and accounts](engineering/features/chat-and-accounts.md) · [Memory and history](engineering/features/memory-and-history.md) · [Peer agents](engineering/features/peers.md) · [Artifacts and schedules](engineering/features/artifacts-and-schedules.md) · [Shut down](engineering/features/shutdown.md) · [Windows conventions](engineering/features/windows-native.md) · [Windows design record](engineering/host/windows-native.md) · [Responsiveness](engineering/frontend/responsiveness.md) |
| Protocol | [Fork protocol changes](../packages/shared/protocol/fork.md) |
| Acceptance | [Chat mode](acceptance/workspace/chat-mode.md) · [Memory and history](acceptance/workspace/memory-and-history.md) · [Artifacts and schedules](acceptance/workspace/artifacts-and-schedules.md) · [Responsiveness](acceptance/workspace/responsiveness.md) · [Peer agents](acceptance/workspace/peer-agents.md) · [Account switching](acceptance/host/account-switching.md) · [Shut down](acceptance/host/shutdown.md) · [Native Windows](acceptance/host/windows-native.md) · [Integration](acceptance/integration.md) |
| Plans | [Upstream merge](roadmap/upstream-merge.md) · [Chat mode](roadmap/chat-mode.md) · [Memory and history](roadmap/memory-and-history.md) · [Artifacts and schedules](roadmap/artifacts-and-schedules.md) · [Responsiveness](roadmap/responsiveness.md) · [Peer agents](roadmap/peer-agents.md) · [Account switching](roadmap/account-switching.md) · [Shut down](roadmap/shutdown.md) · [Native Windows](roadmap/windows-native.md) |
| History | [Claude transcript format report](history/reports/2026-12-06-claude-transcript-format.md) |
