import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, win32 } from 'node:path';
import type { Environment } from '@puddle/shared/node/platform';
import { encodedCommandRuns, windowsShellCommand } from './windows-hook-command.js';
import { stableNodePath } from './stable-node.js';

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const DISPATCHER = 'puddle-hooks-v1.sh';
/** The Windows twin of {@link DISPATCHER}: same V1 argv, run by Node instead of `/bin/sh`. */
export const NODE_DISPATCHER = 'puddle-hooks-v1.mjs';

/**
 * The helper names the V1 dispatchers will run, in their allowlist order.
 * Adding a name changes the dispatcher bytes, and an older live owner without
 * that helper fails closed on it, so only add names for new helpers.
 *
 * Every helper named here must end by itself: on end of stdin and within
 * bounded timeouts for any I/O it does (the current ones read bounded stdin and
 * give each request a short fetch timeout). On POSIX the dispatcher `exec`s the
 * helper, so an agent CLI that kills the hook kills the helper; on Windows the
 * Node dispatcher spawns it as a second process, which a terminated dispatcher
 * does not take with it, and Windows does not reparent it into the agent's tree.
 */
export const MANAGED_HOOK_HELPERS = [
  'puddle-signal.mjs',
  'puddle-turn.mjs',
  'puddle-statusline.mjs',
] as const;

/** Replace only complete helper files; a concurrent hook must never read half a write. */
export function writeManagedHelper(file: string, source: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, source);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * V1 dispatch is deliberately stable across builds. Hooks already registered by
 * an older runtime can read a newer account configuration and still select the
 * owner's immutable helper and Node. Shell quoting preserves literal host paths.
 *
 * On Windows the account files name {@link NODE_DISPATCHER} instead, with the
 * same argv and the same selection rule (docs/engineering/host/windows-native.md): there is no
 * `/bin/sh`, and no single shell every agent CLI runs hooks through.
 */
export function installHookDispatcher(
  directory: string,
  platform: NodeJS.Platform = process.platform,
): void {
  writeManagedHelper(
    join(directory, DISPATCHER),
    `#!/bin/sh
case "$1" in
  ${MANAGED_HOOK_HELPERS.join('|')}) puddle_helper="$1"; shift ;;
  *) exit 1 ;;
esac
if [ -n "\${PUDDLE_AGENT_HELPER_DIR-}" ]; then
  [ -n "\${PUDDLE_AGENT_HELPER_NODE-}" ] || exit 1
  exec "$PUDDLE_AGENT_HELPER_NODE" "$PUDDLE_AGENT_HELPER_DIR/$puddle_helper" "$@"
fi
exec ${quote(process.execPath)} ${quote(directory)}/"$puddle_helper" "$@"
`,
  );
  if (platform === 'win32')
    writeManagedHelper(join(directory, NODE_DISPATCHER), nodeHookDispatcherSource());
}

/**
 * The V1 dispatcher as a Node module, for Windows. `before` runs first (the
 * Claude dispatcher exits there for background copies). With
 * `PUDDLE_AGENT_HELPER_DIR` set it runs that pinned helper on
 * `PUDDLE_AGENT_HELPER_NODE`, failing (never falling back) when the Node
 * variable is empty or the helper cannot run; without it, it runs the
 * account's own helper beside this file on the Node running the dispatcher,
 * which is the writer's Node named in the account file. The helper is spawned
 * rather than imported so that its argv, `import.meta`, stdin and exit status
 * are exactly what the POSIX `exec` gives it. Unlike `exec`, a terminated
 * dispatcher leaves the helper running, so helpers bound their own lifetime
 * (see {@link MANAGED_HOOK_HELPERS}).
 */
export function nodeHookDispatcherSource(before = ''): string {
  return `// puddle hook dispatcher V1 (managed by puddled — safe to delete, reinstalled at boot)
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
${before}const helper = process.argv[2];
if (!${JSON.stringify(MANAGED_HOOK_HELPERS)}.includes(helper)) process.exit(1);
const pinned = process.env.PUDDLE_AGENT_HELPER_DIR;
let node = process.execPath;
let script = join(dirname(fileURLToPath(import.meta.url)), helper);
if (pinned) {
  node = process.env.PUDDLE_AGENT_HELPER_NODE;
  if (!node) process.exit(1);
  script = join(pinned, helper);
}
const result = spawnSync(node, [script, ...process.argv.slice(3)], {
  stdio: 'inherit',
  windowsHide: true,
});
process.exit(result.error || result.status === null ? 1 : result.status);
`;
}

export function managedHookCommand(directory: string, file: string, ...args: string[]): string {
  return managedShellCommand(directory, DISPATCHER, NODE_DISPATCHER, file, args);
}

/**
 * A shell-form command running `file` through a dispatcher: on POSIX the
 * long-standing quoted `/bin/sh` line, on Windows {@link windowsShellCommand}
 * running the Node twin on the writer's stable Node (stableNodePath).
 */
export function managedShellCommand(
  directory: string,
  shDispatcher: string,
  nodeDispatcher: string,
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  node: string = stableNodePath(platform),
  env: Environment = process.env,
): string {
  if (platform !== 'win32')
    return ['/bin/sh', join(directory, shDispatcher), file, ...args].map(quote).join(' ');
  return windowsShellCommand([node, win32.join(directory, nodeDispatcher), file, ...args], env);
}

export interface ManagedHookEntry {
  type: 'command';
  command: string;
  args?: string[];
}

/**
 * A settings entry for agent CLIs whose hooks have only a shell form (Gemini
 * CLI): `{type: 'command', command}` with {@link managedShellCommand}.
 */
export function managedHookEntry(
  directory: string,
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  node: string = stableNodePath(platform),
): ManagedHookEntry {
  return {
    type: 'command',
    command: managedShellCommand(
      directory,
      DISPATCHER,
      NODE_DISPATCHER,
      file,
      args,
      platform,
      node,
    ),
  };
}

/**
 * Whether a settings entry runs the managed helper `file`: named in a shell
 * command (plain, or inside a Windows encoded payload) or in exec-form args,
 * which also recognises the earlier fork's Windows entries for replacement.
 */
export function runsManagedHelper(entry: unknown, file: string): boolean {
  if (entry === null || typeof entry !== 'object') return false;
  const { command, args } = entry as { command?: unknown; args?: unknown };
  return (
    (typeof command === 'string' &&
      (command.includes(file) || encodedCommandRuns(command, file))) ||
    (Array.isArray(args) && args.some((arg) => typeof arg === 'string' && arg.includes(file)))
  );
}

const HELPER_COMMAND =
  /(?:^|[\s/'"])(?:puddle-hooks-v1\.sh|puddle-hooks-v1\.mjs|puddle-prompt-hooks-v1\.sh|puddle-signal\.mjs|puddle-turn\.mjs|puddle-statusline\.mjs|puddle-prompt\.mjs)(?=[\s'"]|$)/;

/** The payload of a Windows encoded-form command (windowsShellCommand), wherever it appears. */
const ENCODED_PAYLOAD = /-EncodedCommand\s+([A-Za-z0-9+/]+={0,2})(?=[\s'"]|$)/g;

/**
 * A process running Puddle's own dispatcher or one of its helpers, as an agent
 * starts them for hooks and the status line. They are short-lived and start
 * again on any account, so the migration preflight leaves them out. On
 * Windows a status line whose paths need quoting runs as an encoded
 * PowerShell command, alone or inside the shell that started it, so the
 * helper is named only in its decoded payload.
 */
export function isManagedHelperCommand(command: string): boolean {
  if (HELPER_COMMAND.test(command)) return true;
  for (const [, payload] of command.matchAll(ENCODED_PAYLOAD)) {
    const script = Buffer.from(payload!, 'base64').toString('utf16le').replaceAll('\\', '/');
    if (HELPER_COMMAND.test(script)) return true;
  }
  return false;
}

/** Recognise only the old two-literal-argument managed command when migrating a status line. */
export function legacyHelperCommand(command: unknown, file: string): boolean {
  if (typeof command !== 'string') return false;
  const match = /^("(?:\\.|[^"\\])+") ("(?:\\.|[^"\\])+")$/.exec(command);
  if (!match) return false;
  try {
    const executable: unknown = JSON.parse(match[1]!);
    return (
      typeof executable === 'string' &&
      basename(executable) === 'node' &&
      JSON.parse(match[2]!) === file
    );
  } catch {
    return false;
  }
}
