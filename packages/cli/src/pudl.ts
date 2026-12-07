#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import {
  puddlangStartSchema,
  PUDDLANG_MAX_SOURCE,
  puddlangOutcomeRequestSchema,
  puddlangOutcomeOperationSchema,
  PROTOCOL_VERSION,
  readHuddleAuthoring,
} from '@puddle/shared';
import { disableCurrentDirectorySearch } from '@puddle/shared/node/platform';
import { connectPuddlang } from './puddlang/client.js';
import { serveMcp } from './puddlang/mcp.js';
import { huddleHelp, parseHuddleCommand, runHuddleCommand } from './huddle/commands.js';

const help = `pudl — Puddle's Ultimate Domain Language (puddlang)

  pudl run script.ts [--input JSON] [--detach]
  pudl context
  pudl status <run-id>
  pudl logs <run-id> [--after sequence]
  pudl cancel <run-id>
  pudl outcomes <run-id> [--after operation-id]
  pudl outcome <run-id> <operation-id> --read|--discard --fingerprint fingerprint
  pudl mcp

  pudl huddle list|inspect|validate [huddle-id] --project ID --worktree ABSOLUTE_ROOT
  pudl huddle authoring [asset-path]
  pudl huddle runtime|start|apply|run|interrupt|resume|stop|history <session-id> [--request JSON]
  pudl huddle --help

Connection: --host user@host --profile name-or-id
Run options: --id UUID --account agent=label-or-id (repeatable)
             --max-turns 50 --max-agents 8 --timeout-ms 3600000

Host commands require a running daemon with application protocol major ${PROTOCOL_VERSION.major}.
Huddle authoring lists/reads client-bundled assets without a daemon connection.
Programme runs also require a supported agent on that host.
Outcome controls require protocol 26.1+. Read/discard explicitly releases retained
outcomes for later reclamation; it never resumes the programme or replays a prompt.
Claude Code, Codex, OpenCode and Gemini CLI support interactive and headless modes.
Profiles/accounts/projects are selected on the execution host. Programs are
trusted host code. Closing the CLI detaches; use cancel to stop a run.
`;

// Windows: a programme name that reaches spawn unresolved never runs from the
// working directory. POSIX never searches it.
disableCurrentDirectorySearch();

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      host: { type: 'string' },
      profile: { type: 'string' },
      project: { type: 'string' },
      worktree: { type: 'string' },
      name: { type: 'string' },
      request: { type: 'string' },
      input: { type: 'string' },
      detach: { type: 'boolean' },
      id: { type: 'string' },
      account: { type: 'string', multiple: true },
      after: { type: 'string' },
      'max-turns': { type: 'string' },
      'max-agents': { type: 'string' },
      'timeout-ms': { type: 'string' },
      read: { type: 'boolean' },
      discard: { type: 'boolean' },
      fingerprint: { type: 'string' },
    },
  });
  if (values.help || !positionals.length) {
    process.stdout.write(positionals[0] === 'huddle' ? huddleHelp : help);
    return;
  }
  const [command, argument] = positionals;
  if (
    ![
      'run',
      'context',
      'status',
      'logs',
      'cancel',
      'mcp',
      'outcomes',
      'outcome',
      'huddle',
    ].includes(command!)
  )
    throw new Error(help);
  const needsArgument = ['run', 'status', 'logs', 'cancel', 'outcomes'].includes(command!);
  if (
    command !== 'huddle' &&
    positionals.length !== (command === 'outcome' ? 3 : needsArgument ? 2 : 1)
  )
    throw new Error(help);
  if (
    command !== 'huddle' &&
    [values.project, values.worktree, values.name, values.request].some(
      (value) => value !== undefined,
    )
  )
    throw new Error('--project, --worktree, --name and --request belong to huddle commands');
  if (
    command === 'huddle' &&
    Object.keys(values).some(
      (key) => !['host', 'profile', 'project', 'worktree', 'name', 'request', 'help'].includes(key),
    )
  )
    throw new Error(huddleHelp);
  const huddle = command === 'huddle' ? parseHuddleCommand(positionals.slice(1), values) : null;
  if (huddle?.action === 'authoring') {
    if (values.host !== undefined || values.profile !== undefined)
      throw new Error('Authoring reads bundled-client assets; omit --host and --profile');
    process.stdout.write(JSON.stringify(readHuddleAuthoring(huddle.input.path), null, 2) + '\n');
    return;
  }
  if (command !== 'outcome' && (values.read || values.discard || values.fingerprint))
    throw new Error(help);
  const disposition =
    command === 'outcome'
      ? (() => {
          if (Boolean(values.read) === Boolean(values.discard))
            throw new Error('Choose exactly one of --read or --discard');
          return {
            operation: puddlangOutcomeOperationSchema.parse(Number(positionals[2])),
            request: puddlangOutcomeRequestSchema.parse({
              action: values.read ? 'read' : 'discard',
              fingerprint: values.fingerprint,
            }),
          };
        })()
      : null;
  let submission;
  if (command === 'run') {
    if ((await stat(argument!)).size > PUDDLANG_MAX_SOURCE)
      throw new Error('Program exceeds 256 KiB');
    const accounts: Record<string, string | number> = {};
    for (const entry of values.account ?? []) {
      const match = /^([^=]+)=(.+)$/.exec(entry);
      if (!match) throw new Error('--account requires agent=label-or-id');
      accounts[match[1]!] = /^\d+$/.test(match[2]!) ? Number(match[2]) : match[2]!;
    }
    submission = puddlangStartSchema.parse({
      id: values.id ?? randomUUID(),
      source: await readFile(argument!, 'utf8'),
      input: values.input === undefined ? undefined : JSON.parse(values.input),
      accounts,
      max_turns: values['max-turns'] === undefined ? undefined : Number(values['max-turns']),
      max_agents: values['max-agents'] === undefined ? undefined : Number(values['max-agents']),
      timeout_ms: values['timeout-ms'] === undefined ? undefined : Number(values['timeout-ms']),
    });
  }
  const connection = await connectPuddlang(
    values.host,
    values.profile ?? (values.host ? undefined : process.env['PUDDLE_PROFILE_ID']),
  );
  const { client } = connection;
  const print = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  const interrupt = () => {
    void connection.close().finally(() => process.exit(130));
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    if (huddle) {
      process.exitCode = await runHuddleCommand(client.huddles, huddle, print);
      return;
    }
    if (command === 'mcp') {
      await serveMcp(client, process.stdin, process.stdout);
      return;
    }
    if (command === 'context') {
      print(await client.context());
      return;
    }
    if (command === 'status') {
      print(await client.status(argument!));
      return;
    }
    if (command === 'cancel') {
      print(await client.cancel(argument!));
      return;
    }
    if (command === 'outcomes') {
      const after =
        values.after === undefined
          ? undefined
          : puddlangOutcomeOperationSchema.parse(Number(values.after));
      print(await client.outcomes(argument!, after));
      return;
    }
    if (disposition) {
      print(await client.disposeOutcome(argument!, disposition.operation, disposition.request));
      return;
    }
    if (command === 'logs') {
      let after = Number(values.after ?? 0);
      if (!Number.isSafeInteger(after) || after < 0)
        throw new Error('--after must be a non-negative integer');
      for (;;) {
        const { events } = await client.events(argument!, after);
        for (const event of events) process.stdout.write(JSON.stringify(event) + '\n');
        if (!events.length) break;
        after = events.at(-1)!.sequence;
      }
      return;
    }
    if (!submission) return;
    // Print before POST: even an uncertain response can be looked up by id.
    process.stderr.write(`Run ${submission.id} (profile ${client.profile})\n`);
    let run = await client.start(submission);
    if (values.detach) {
      print(run);
      return;
    }
    while (run.status === 'running') {
      await delay(500);
      run = await client.status(run.id);
    }
    print(run);
    if (run.status !== 'completed') process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    await connection.close();
  }
}
void main().catch((error: unknown) => {
  process.stderr.write(`pudl: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
