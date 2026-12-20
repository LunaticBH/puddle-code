/**
 * The puddle-history skill's command lines (memory and history M13, SPEC §5
 * "Past-chat search skill (Claude Code)"), taken from SKILL.md's own fences and
 * run through real shells: Git Bash or /bin/bash, /bin/zsh -f on POSIX, and
 * Windows PowerShell 5.1. This shows the lines start the script and that the
 * single quotes keep a word such as `$(echo INJECTED)` from being expanded.
 * It does not show which shell Claude Code uses, or whether a rule matches
 * without a permission question (fact H6 stays open).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HISTORY_SKILL_FILES } from '../../../src/agents/claude-code/skills/puddle-history-assets.js';
import { historyRouteUrl, writeHistoryRoute } from '../../../src/history/route-file.js';
import {
  fakeHistoryServer,
  historyRuntimeHome,
  installHistorySkillCopy,
  type FakeHistoryServer,
} from '../../helpers/history-skill-script.js';

const windows = process.platform === 'win32';

const U2 =
  'Past-chat search is not available in this session right now. It may be turned off, it may not be offered for this kind of session, this session may not be connected to Puddle yet, or Puddle may not be running.';
const NO_MATCH = 'No earlier chat matched these words.';
const INJECTION = '$(echo INJECTED) two';

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

interface Shell {
  name: string;
  fence: 'bash' | 'powershell';
  /** The executable and the arguments before the line, or the reason the shell is skipped. */
  command: { file: string; args: string[] } | { skip: string };
}

function shells(): Shell[] {
  const bash: Shell['command'] = windows
    ? existsSync(GIT_BASH)
      ? { file: GIT_BASH, args: ['-c'] }
      : { skip: `Git Bash is absent at ${GIT_BASH}` }
    : existsSync('/bin/bash')
      ? { file: '/bin/bash', args: ['-c'] }
      : { skip: '/bin/bash is absent' };
  const zsh: Shell['command'] = windows
    ? { skip: 'zsh is checked on POSIX only' }
    : existsSync('/bin/zsh')
      ? { file: '/bin/zsh', args: ['-f', '-c'] }
      : { skip: '/bin/zsh is absent' };
  const powershell: Shell['command'] = windows
    ? { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command'] }
    : { skip: 'Windows PowerShell is checked on Windows only' };
  return [
    { name: 'bash', fence: 'bash', command: bash },
    { name: 'zsh', fence: 'bash', command: zsh },
    { name: 'powershell', fence: 'powershell', command: powershell },
  ];
}

const SHORT_START = '"${CLAUDE_SKILL_DIR}/bin/puddle-history" ';
const LONG_START = '"$PUDDLE_AGENT_HELPER_NODE" ';

/**
 * The search command line inside SKILL.md's fence of that kind: the short
 * form (Bash only, F3) or the long form. PowerShell has the long form only.
 */
function searchLine(fence: 'bash' | 'powershell', form: 'short' | 'long' = 'long'): string {
  const skill = HISTORY_SKILL_FILES.find((file) => file.name === 'SKILL.md');
  if (!skill) throw new Error('SKILL.md is missing');
  const lines = skill.text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] !== `\`\`\`${fence}`) continue;
    const line = lines[i + 1] ?? '';
    if (!line.includes(' search ')) continue;
    if (fence === 'powershell') {
      if (form === 'long') return line;
      continue;
    }
    if (line.startsWith(form === 'short' ? SHORT_START : LONG_START)) return line;
  }
  throw new Error(`no ${form} ${fence} search line`);
}

interface ShellRun {
  stdout: string;
  stderr: string;
  code: number | null;
}

function runShell(
  file: string,
  args: string[],
  line: string,
  env: Record<string, string>,
): Promise<ShellRun> {
  const child = spawn(file, [...args, line], { env, windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => (stdout += chunk));
  child.stderr.on('data', (chunk: string) => (stderr += chunk));
  const kill = setTimeout(() => child.kill(), 20_000);
  return new Promise((done, fail) => {
    child.on('error', (error) => {
      clearTimeout(kill);
      fail(error);
    });
    child.on('close', (code) => {
      clearTimeout(kill);
      done({ stdout, stderr, code });
    });
  });
}

let copyRoot: string;
let configDir: string;
let skillDir: string;
const created: string[] = [];
const servers: FakeHistoryServer[] = [];

beforeAll(() => {
  copyRoot = mkdtempSync(join(tmpdir(), 'puddle-history-shells-'));
  ({ configDir, skillDir } = installHistorySkillCopy(copyRoot));
});

afterAll(() => {
  rmSync(copyRoot, { recursive: true, force: true });
});

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The test's own environment with the three names set over it, as the brief says. */
function shellEnv(helperDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.PUDDLE_AGENT_HELPER_NODE = process.execPath;
  env.CLAUDE_CONFIG_DIR = configDir;
  env.PUDDLE_AGENT_HELPER_DIR = helperDir;
  return env;
}

describe.each(shells())('the $name search line', (shell) => {
  const command = shell.command;
  const skip = 'skip' in command ? command.skip : null;

  it.skipIf(skip !== null)(
    `prints the not-available line with no route file${skip ? ` (${skip})` : ''}`,
    async () => {
      if ('skip' in command) return;
      const { home, helperDir } = historyRuntimeHome();
      created.push(home);
      const line = searchLine(shell.fence).replace("'<words>'", "'two words'");
      expect(line).toContain("'two words'");
      const result = await runShell(command.file, command.args, line, shellEnv(helperDir));
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`${U2}\n`);
    },
  );

  it.skipIf(skip !== null)(
    `sends single-quoted words unexpanded${skip ? ` (${skip})` : ''}`,
    async () => {
      if ('skip' in command) return;
      const { home, id, helperDir } = historyRuntimeHome();
      created.push(home);
      const token = `ph_${randomBytes(32).toString('hex')}`;
      const reply = `phr_${randomBytes(32).toString('hex')}`;
      const server = await fakeHistoryServer(
        (_req, _res, context) => {
          context.send({
            status: 200,
            body: {
              v: 1,
              conversations: [],
              coverage: { known: 1, searched: 1, building: false },
              incomplete: false,
              trimmed: false,
            },
          });
        },
        { reply: () => reply },
      );
      servers.push(server);
      const written = await writeHistoryRoute(
        home,
        id,
        { version: 1, url: historyRouteUrl(server.port), token, reply },
        { current: () => true },
      );
      expect(written).toBe('written');
      const line = searchLine(shell.fence).replace("'<words>'", `'${INJECTION}'`);
      expect(line).toContain(`'${INJECTION}'`);
      const result = await runShell(command.file, command.args, line, shellEnv(helperDir));
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`${NO_MATCH}\n`);
      expect(server.requests).toHaveLength(2);
      expect(server.requests[0]!.url).toBe('/agent-history/search');
      const sent = new URL(server.requests[1]!.url, 'http://127.0.0.1');
      expect(sent.pathname).toBe('/agent-history/search');
      expect(sent.searchParams.get('q')).toBe(INJECTION);
      expect(result.stdout.includes(token)).toBe(false);
      expect(result.stdout.includes(reply)).toBe(false);
    },
  );
});

/**
 * The short form (F3) as Claude Code runs it after putting the skill folder
 * in place of `${CLAUDE_SKILL_DIR}`, with forward slashes, as probe 2 saw.
 * The copy's folder name holds a space and an apostrophe.
 */
describe.each(shells().filter((shell) => shell.fence === 'bash'))(
  'the $name short search line',
  (shell) => {
    const command = shell.command;
    const skip = 'skip' in command ? command.skip : null;
    const withFolder = () =>
      searchLine('bash', 'short').replace('${CLAUDE_SKILL_DIR}', skillDir.replaceAll('\\', '/'));

    it.skipIf(skip !== null)(
      `runs the short form with the skill folder put in${skip ? ` (${skip})` : ''}`,
      async () => {
        if ('skip' in command) return;
        const { home, helperDir } = historyRuntimeHome();
        created.push(home);
        const line = withFolder().replace("'<words>'", "'two words'");
        expect(line).toContain("'two words'");
        expect(line.includes('${')).toBe(false);
        const result = await runShell(command.file, command.args, line, shellEnv(helperDir));
        expect(result.stderr).toBe('');
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(`${U2}\n`);
      },
    );

    it.skipIf(skip !== null)(
      `sends single-quoted words unexpanded through the short form${skip ? ` (${skip})` : ''}`,
      async () => {
        if ('skip' in command) return;
        const { home, id, helperDir } = historyRuntimeHome();
        created.push(home);
        const token = `ph_${randomBytes(32).toString('hex')}`;
        const reply = `phr_${randomBytes(32).toString('hex')}`;
        const server = await fakeHistoryServer(
          (_req, _res, context) => {
            context.send({
              status: 200,
              body: {
                v: 1,
                conversations: [],
                coverage: { known: 1, searched: 1, building: false },
                incomplete: false,
                trimmed: false,
              },
            });
          },
          { reply: () => reply },
        );
        servers.push(server);
        const written = await writeHistoryRoute(
          home,
          id,
          { version: 1, url: historyRouteUrl(server.port), token, reply },
          { current: () => true },
        );
        expect(written).toBe('written');
        const line = withFolder().replace("'<words>'", `'${INJECTION}'`);
        expect(line).toContain(`'${INJECTION}'`);
        const result = await runShell(command.file, command.args, line, shellEnv(helperDir));
        expect(result.stderr).toBe('');
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(`${NO_MATCH}\n`);
        expect(server.requests).toHaveLength(2);
        const sent = new URL(server.requests[1]!.url, 'http://127.0.0.1');
        expect(sent.pathname).toBe('/agent-history/search');
        expect(sent.searchParams.get('q')).toBe(INJECTION);
      },
    );

    it.skipIf(skip !== null)(
      `reports a short form whose variable was not put in as not found${skip ? ` (${skip})` : ''}`,
      async () => {
        if ('skip' in command) return;
        const { home, helperDir } = historyRuntimeHome();
        created.push(home);
        const line = searchLine('bash', 'short').replace("'<words>'", "'two words'");
        expect(line.startsWith('"${CLAUDE_SKILL_DIR}/bin/puddle-history" ')).toBe(true);
        const env = shellEnv(helperDir);
        delete env.CLAUDE_SKILL_DIR;
        // The shell's own message depends on the locale, so only its effect is checked.
        const result = await runShell(command.file, command.args, line, env);
        expect(result.stdout).toBe('');
        expect(result.code).toBe(127);
      },
    );
  },
);
