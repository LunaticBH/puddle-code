import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LifecycleLaunchContext } from '../../adapter.js';

// The native remote TUI exits cleanly when its displayed fork closes. The shell
// keeps the PTY and only replaces that display client after an exact close.
// Each invocation inherits the original terminal directly, including SIGWINCH.
const viewer = `
receipt=$1 endpoint=$2 workspace=$3 config=$4 permissions=$5
shift 5
while :; do
  codex --remote "$endpoint" -C "$workspace" -c "$config" "$@" || exit "$?"
  [ -f "$receipt" ] || exit 0
  IFS= read -r ref < "$receipt" && rm -f "$receipt" || exit 1
  set -- resume
  if [ "$permissions" = skip ]; then set -- "$@" --dangerously-bypass-approvals-and-sandbox; fi
  set -- "$@" "$ref"
done
`;

export class CodexForkViewer {
  private readonly receipt: string;
  private pending: {
    parent: string;
    child: string;
    kind: 'fork' | 'fresh';
    released: boolean;
  } | null = null;

  constructor(private readonly forkTarget: NonNullable<LifecycleLaunchContext['detachedFork']>) {
    this.receipt = join(forkTarget.directory, 'codex-view-' + randomUUID());
  }

  command(remoteUrl: string, context: LifecycleLaunchContext, unloadConfig: string) {
    return {
      binary: '/bin/sh',
      args: [
        '-c',
        viewer,
        'puddle-codex',
        this.receipt,
        remoteUrl,
        context.opts.worktreePath,
        unloadConfig,
        context.opts.skipPermissions ? 'skip' : 'normal',
        ...context.args,
      ],
    };
  }
  begin(parent: string, child: string, kind: 'fresh' | 'fork') {
    if (this.pending) throw new Error('Another Codex fork is still opening');
    this.pending = { parent, child, kind, released: false };
  }
  closed(child: unknown) {
    if (!this.pending || this.pending.child !== child || this.pending.released) return;
    writeFileSync(this.receipt + '.tmp', this.pending.parent + '\n', { mode: 0o600 });
    renameSync(this.receipt + '.tmp', this.receipt);
    this.pending.released = true;
  }
  get replacing() {
    return this.pending?.released === true;
  }
  get child() {
    return this.pending?.child;
  }
  resumed(ref: string) {
    if (!this.pending?.released || this.pending.parent !== ref) return false;
    this.forkTarget.ready(ref, this.pending.child, this.pending.kind);
    this.pending = null;
    return true;
  }
  dispose() {
    rmSync(this.receipt, { force: true });
    rmSync(this.receipt + '.tmp', { force: true });
  }
}
