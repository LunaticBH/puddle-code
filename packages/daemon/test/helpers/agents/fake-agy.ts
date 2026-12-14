import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFakeExecutable } from '../fake-executable.js';

/**
 * A deterministic fake Antigravity CLI for K24. `--version` prints the
 * version it was made with. Any other run plays a script of hook events: it
 * reads hooks.json from its own home's global customisation root
 * (`<USERPROFILE or HOME>/.gemini/config/hooks.json`), and for each event runs
 * every enabled hook's handlers in order, as hooks.md describes Antigravity
 * doing: through `sh -c` on POSIX and `cmd /c` on Windows, in the folder that
 * holds hooks.json, with the payload as JSON on stdin and the handler's
 * timeout (30 seconds when unset). A failing, slow or silent handler is
 * recorded and the script goes on (fail open). The payloads have exactly the
 * fields of hooks.md's examples. Each handler's exit code, stdout and time go
 * to the log file the script names.
 */
export interface FakeAgyStep {
  event: 'SessionStart' | 'PreInvocation' | 'Stop';
  conversationId: string;
  rootConversationId?: string;
  /** Replaces the whole stdin payload (raw text), for malformed input. */
  raw?: string;
  invocationNum?: number;
}

export interface FakeAgyRun {
  event: string;
  hook: string;
  code: number | null;
  stdout: string;
  ms: number;
  timedOut: boolean;
}

const SOURCE = (version: string) => `
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
if (process.argv[2] === '--version') {
  process.stdout.write(${JSON.stringify(version)} + '\\n');
  process.exit(0);
}
const [scriptFile, logFile, workspace] = process.argv.slice(2);
const home = process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME;
const hooksFile = join(home, '.gemini', 'config', 'hooks.json');
let hooks = {};
try {
  hooks = JSON.parse(readFileSync(hooksFile, 'utf8'));
} catch {}
const runs = [];
function run(handler, payload, event, name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const shell = process.platform === 'win32' ? ['cmd.exe', ['/c', handler.command]] : ['/bin/sh', ['-c', handler.command]];
    const child = spawn(shell[0], shell[1], {
      cwd: dirname(hooksFile),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let stdout = '';
    let timedOut = false;
    child.stdout.on('data', (data) => { stdout += data; });
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, (handler.timeout ?? 30) * 1000);
    child.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer);
      runs.push({ event, hook: name, code, stdout, ms: Date.now() - started, timedOut });
      resolve();
    });
  });
}
const steps = JSON.parse(readFileSync(scriptFile, 'utf8'));
for (const step of steps) {
  const common = {
    conversationId: step.conversationId,
    ...(step.rootConversationId === undefined ? {} : { rootConversationId: step.rootConversationId }),
    workspacePaths: [workspace],
    transcriptPath: join(workspace, '.gemini', 'antigravity-cli', 'transcript.jsonl'),
    artifactDirectoryPath: join(workspace, '.gemini', 'antigravity-cli', 'artifacts'),
    modelName: 'auto',
    lastUserInput: 'Fix the failing unit test',
    hookEventName: step.event,
    cwd: workspace,
  };
  const extra =
    step.event === 'PreInvocation'
      ? { invocationNum: step.invocationNum ?? 0, initialNumSteps: 10 }
      : step.event === 'Stop'
        ? { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: false }
        : {};
  const payload = step.raw ?? JSON.stringify({ ...extra, ...common });
  for (const [name, spec] of Object.entries(hooks)) {
    if (spec === null || typeof spec !== 'object' || spec.enabled === false) continue;
    for (const handler of Array.isArray(spec[step.event]) ? spec[step.event] : []) {
      if (handler && typeof handler.command === 'string') await run(handler, payload, step.event, name);
    }
  }
}
writeFileSync(logFile, JSON.stringify(runs));
`;

/** Writes the fake `agy` (an npm-style shim on Windows) into `dir`. */
export function writeFakeAgy(dir: string, version: string): string {
  return writeFakeExecutable(dir, 'agy', SOURCE(version));
}

/**
 * Plays `steps` through the fake in `dir` with `env` (the agent's launch
 * environment), the agent working in `workspace`, and returns what each
 * handler did.
 */
export async function playFakeAgy(
  dir: string,
  env: Record<string, string>,
  workspace: string,
  steps: FakeAgyStep[],
): Promise<FakeAgyRun[]> {
  const scratch = mkdtempSync(join(tmpdir(), 'puddle-fake-agy-'));
  try {
    const script = join(scratch, 'script.json');
    const log = join(scratch, 'log.json');
    writeFileSync(script, JSON.stringify(steps));
    const child = spawn(process.execPath, [join(dir, 'agy.mjs'), script, log, workspace], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', (data) => {
      stderr += String(data);
    });
    const [code] = (await once(child, 'close')) as [number | null];
    if (code !== 0) throw new Error(`fake agy exited ${code}: ${stderr}`);
    return JSON.parse(readFileSync(log, 'utf8')) as FakeAgyRun[];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
