# Acceptance checks

[Documentation](../README.md) · [Test commands and native test boundaries](../engineering/development.md)

Use the feature records for current checks and outstanding platform evidence. Older results describe the versions and environments tested at the time.

## Feature records

- [Persistent runtimes](persistent-runtimes/README.md) covers ownership, updates, adoption and removal.
- [Desktop windows](windows/README.md) covers headless verification and outstanding native checks.
- [Huddles](huddle/README.md) covers the implementation audit, evidence and remaining gates.

## Host and workspace checks

| Area | Checks |
| --- | --- |
| Host lifecycle | [Background frontend](host/background-frontend.md) · [Refresh](host/refresh.md) · [Connection authority](host/connection-authority.md) |
| Sessions | [Captured environment](host/captured-env.md) · [Account migration](host/tier1-migration.md) · [puddlang](workspace/puddlang.md) |
| Editor | [Code and notebooks](workspace/code-and-notebooks.md) · [LaTeX](workspace/latex-support.md) |
| Remote access | [Mobile](workspace/mobile-access.md) · [Notifications](workspace/notifications.md) |

## Original phase checks

These scripts follow the original development sequence. Check current commands before using an older fixture.

1. [Daemon core](phases/phase-1.md)
2. [UI shell](phases/phase-2.md)
3. [Files, diff and history](phases/phase-3.md)
4. [Terminal links](phases/phase-4.md)
5. [Forwarded applications](phases/phase-5.md)
6. [CLI, bootstrap and SSH](phases/phase-6.md)
7. [Agent adapters](phases/phase-7-agents.md)
