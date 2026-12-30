import { describe, expect, it, vi } from 'vitest';
import {
  migrationPreflightSchema,
  type RuntimeState,
  type Session,
  type SessionStatus,
} from '@puddle/shared';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { isManagedHelperCommand } from '../../../src/agents/managed-helpers.js';
import { windowsShellCommand } from '../../../src/agents/windows-hook-command.js';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import { windowsProcessRows } from '../../../src/sessions/migration/windows-processes.js';
import {
  computeMigrationPreflight,
  matchesMcpServer,
  MigrationPreflights,
  parseElapsed,
  parseProcessTable,
  redactCommand,
  UNREAD_COMMAND,
  type PreflightOptions,
  type ProcessRow,
} from '../../../src/sessions/migration/preflight.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const RUNTIME = '22222222-2222-4222-8222-222222222222';
const SEGMENT = '33333333-3333-4333-8333-333333333333';
const AGENT_GENERATION = '44444444-4444-4444-8444-444444444444';
const SHELL_GENERATION = '55555555-5555-4555-8555-555555555555';

function fixture(status: SessionStatus = 'waiting_input') {
  const session = {
    id: SESSION,
    kind: 'agent',
    status,
    account_id: 1,
    agent_session_ref: 'ref',
    worktree_path: '/work/tree',
  } as Session;
  const owner = {
    runtime_id: RUNTIME,
    incarnation: 'incarnation',
    launch_id: 'launch',
    active_session_id: SESSION,
    active_segment_id: SEGMENT,
  } as RuntimeBinding;
  // Presentation consumes these fields; complete state validation belongs to runtime IPC.
  const state = {
    state: 'running',
    identity: { runtime_id: RUNTIME },
    binding: { session_id: SESSION, segment_id: SEGMENT },
    terminals: [
      { term: 'agent', generation: AGENT_GENERATION, pid: 100, exit_code: null },
      { term: 'shell-1', generation: SHELL_GENERATION, pid: 200, exit_code: null },
      { term: 'shell-2', generation: SHELL_GENERATION, pid: 300, exit_code: 0 },
    ],
  } as unknown as RuntimeState;
  const rows: ProcessRow[] = [
    { pid: 1, parent: 0, elapsed: 9999, command: '/sbin/init' },
    { pid: 100, parent: 1, elapsed: 900, command: 'claude --resume ref' },
    { pid: 101, parent: 100, elapsed: 800, command: 'node /opt/mcp/server.js --stdio' },
    { pid: 102, parent: 101, elapsed: 800, command: 'python helper.py' },
    { pid: 103, parent: 100, elapsed: 600, command: 'sleep 600' },
    {
      pid: 104,
      parent: 100,
      elapsed: 1,
      command: "/bin/sh '/acct/puddle-hooks-v1.sh' 'puddle-statusline.mjs'",
    },
    { pid: 105, parent: 104, elapsed: 1, command: '/usr/bin/node /helpers/puddle-statusline.mjs' },
    { pid: 106, parent: 100, elapsed: 2, command: 'git status' },
    { pid: 200, parent: 1, elapsed: 900, command: '-bash' },
    { pid: 201, parent: 200, elapsed: 700, command: 'npm run dev' },
    { pid: 300, parent: 1, elapsed: 900, command: 'zsh' },
    { pid: 301, parent: 300, elapsed: 700, command: 'orphaned-by-exited-terminal' },
    { pid: 999, parent: 1, elapsed: 900, command: 'unrelated' },
  ];
  let table = new Map(rows.map((row) => [row.pid, row]));
  return {
    session,
    owner,
    state,
    rows,
    setTable(next: ProcessRow[]) {
      table = new Map(next.map((row) => [row.pid, row]));
    },
    compute(options: { platform?: NodeJS.Platform; fail?: boolean } = {}) {
      return computeMigrationPreflight(
        {
          session,
          owner,
          state,
          mcp: [{ command: 'node', args: ['/opt/mcp/server.js', '--stdio'] }],
        },
        {
          platform: options.platform ?? 'linux',
          readProcesses: async () => {
            if (options.fail) throw new Error('ps failed');
            return table;
          },
        },
      ).then((value) => migrationPreflightSchema.parse(value));
    },
  };
}

describe('migration preflight', () => {
  it('lists every live terminal descendant, marks MCP servers and leaves helpers out', async () => {
    const f = fixture();
    const preflight = await f.compute();
    expect(preflight.busy).toBe(false);
    expect(preflight.reason).toBeNull();
    expect(preflight.omitted).toBe(0);
    expect(preflight.processes).toEqual([
      // MCP entries name only the executable: their arguments can carry credentials.
      { pid: 101, term: 'agent', command: 'node', kind: 'mcp', elapsed_seconds: 800 },
      { pid: 102, term: 'agent', command: 'python', kind: 'mcp', elapsed_seconds: 800 },
      { pid: 103, term: 'agent', command: 'sleep 600', kind: 'process', elapsed_seconds: 600 },
      { pid: 106, term: 'agent', command: 'git status', kind: 'process', elapsed_seconds: 2 },
      { pid: 201, term: 'shell-1', command: 'npm run dev', kind: 'process', elapsed_seconds: 700 },
    ]);
  });

  it('fingerprints only long-lived non-MCP processes', async () => {
    const f = fixture();
    const original = (await f.compute()).fingerprint;
    // A new helper run, a young tool child and an MCP restart change nothing.
    f.setTable([
      ...f.rows.filter(({ pid }) => ![104, 105, 106, 101, 102].includes(pid)),
      { pid: 107, parent: 100, elapsed: 0, command: "/bin/sh '/acct/puddle-hooks-v1.sh' x" },
      { pid: 108, parent: 100, elapsed: 3, command: 'rg pattern' },
      { pid: 109, parent: 100, elapsed: 50, command: 'node /opt/mcp/server.js --stdio' },
    ]);
    expect((await f.compute()).fingerprint).toBe(original);
    // A long-lived background command that appears changes it.
    f.setTable([...f.rows, { pid: 110, parent: 100, elapsed: 30, command: 'make watch' }]);
    expect((await f.compute()).fingerprint).not.toBe(original);
    // So does one that ended.
    f.setTable(f.rows.filter(({ pid }) => pid !== 201));
    expect((await f.compute()).fingerprint).not.toBe(original);
  });

  it('binds the runtime identity, terminal generations and turn state', async () => {
    const f = fixture();
    const original = (await f.compute()).fingerprint;
    f.session.status = 'running';
    const busy = await f.compute();
    expect(busy.busy).toBe(true);
    expect(busy.fingerprint).not.toBe(original);
    f.session.status = 'waiting_input';
    f.owner.launch_id = 'another launch';
    expect((await f.compute()).fingerprint).not.toBe(original);
    f.owner.launch_id = 'launch';
    f.state.terminals[1]!.generation = AGENT_GENERATION;
    expect((await f.compute()).fingerprint).not.toBe(original);
    f.state.terminals[1]!.generation = SHELL_GENERATION;
    expect((await f.compute()).fingerprint).toBe(original);
  });

  it('treats a live session without an owner on win32 as it does elsewhere', async () => {
    const f = fixture();
    const read = vi.fn(async () => new Map<number, ProcessRow>());
    const compute = () =>
      computeMigrationPreflight(
        { session: f.session, owner: null, state: null, mcp: [] },
        { platform: 'win32', readProcesses: read },
      );
    expect(await compute()).toMatchObject({ processes: null, reason: 'runtime_unavailable' });
    // Nothing is live, so nothing would be stopped and no process table is needed.
    f.session.status = 'exited';
    expect(await compute()).toMatchObject({ processes: [], reason: null });
    expect(read).not.toHaveBeenCalled();
  });

  it('redacts credentials from listed commands and still fingerprints the full command', async () => {
    const f = fixture();
    const secrets = [
      'sk-live-0123456789',
      'hunter2',
      'eyJhbGciOiJIUzI1NiJ9',
      'pg-pass',
      'ghp_abcdef',
      'mcp-arg-token',
    ];
    const jobs = [
      'some-cli --api-key sk-live-0123456789 serve',
      'deploy --password=hunter2',
      "curl -H 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9' https://example.test",
      'psql postgres://admin:pg-pass@db.internal/app',
      'env GITHUB_TOKEN=ghp_abcdef make release',
    ];
    const table = (first = jobs[0]!) => [
      ...f.rows.filter(({ pid }) => pid !== 101),
      { pid: 101, parent: 100, elapsed: 800, command: 'node /opt/mcp/server.js --stdio' },
      {
        pid: 120,
        parent: 101,
        elapsed: 800,
        command: 'node /opt/mcp/server.js --key mcp-arg-token',
      },
      ...jobs.map((command, index) => ({
        pid: 130 + index,
        parent: 200,
        elapsed: 100,
        command: index === 0 ? first : command,
      })),
    ];
    f.setTable(table());
    const preflight = await f.compute();
    const reply = JSON.stringify(preflight);
    for (const secret of secrets) expect(reply).not.toContain(secret);
    const jobPids = ({ pid }: { pid: number }) => pid >= 130 && pid < 140;
    expect(preflight.processes!.filter(jobPids).map((p) => p.command)).toEqual([
      'some-cli --api-key [redacted] serve',
      'deploy --password=[redacted]',
      "curl -H 'Authorization: [redacted]' https://example.test",
      'psql postgres://[redacted]@db.internal/app',
      'env GITHUB_TOKEN=[redacted] make release',
    ]);
    expect(preflight.processes!.find(({ pid }) => pid === 120)?.command).toBe('node');
    // The fingerprint still binds the unredacted command.
    f.setTable(table('some-cli --api-key sk-live-9999999999 serve'));
    expect((await f.compute()).fingerprint).not.toBe(preflight.fingerprint);
    f.setTable(table());
    expect((await f.compute()).fingerprint).toBe(preflight.fingerprint);
  });

  // Redaction changes only the text shown. The fingerprint was taken from the
  // previous patterns on 2026-12-29, before the gaps were closed, and must not move.
  it('keeps the fingerprint of commands the newer patterns hide', async () => {
    const f = fixture();
    const commands = [
      'curl -H "X-Api-Key: S3CR3T" -u user:S3CR3T https://user:ab/cd@host/x',
      'mysql -uroot -pS3CR3T app',
      'tool --password=ab"cd run',
    ];
    f.setTable([
      ...f.rows,
      ...commands.map((command, index) => ({
        pid: 140 + index,
        parent: 200,
        elapsed: 100,
        command,
      })),
    ]);
    const preflight = await f.compute();
    expect(preflight.fingerprint).toBe(
      '309acf1cac1fdf2c92cf153a768c78c7fe3104a9a0b4d5e5db1d04f3389fe556',
    );
    expect(JSON.stringify(preflight)).not.toContain('S3CR3T');
  });

  it('reports a failed or incomplete process table instead of an empty list', async () => {
    const f = fixture();
    expect(await f.compute({ fail: true })).toMatchObject({
      processes: null,
      reason: 'inspection_failed',
    });
    f.setTable(f.rows.filter(({ pid }) => pid !== 200));
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
  });

  it('reports an owner it cannot inspect as unavailable, and nothing to stop as empty', async () => {
    const f = fixture();
    const unavailable = await computeMigrationPreflight(
      { session: f.session, owner: f.owner, state: null, mcp: [] },
      { platform: 'linux', readProcesses: async () => new Map() },
    );
    expect(unavailable).toMatchObject({ processes: null, reason: 'runtime_unavailable' });
    f.session.status = 'exited';
    const idle = await computeMigrationPreflight(
      { session: f.session, owner: null, state: null, mcp: [] },
      { platform: 'linux', readProcesses: async () => new Map() },
    );
    expect(idle).toMatchObject({ processes: [], reason: null, busy: false });
    f.session.status = 'running';
    const legacy = await computeMigrationPreflight(
      { session: f.session, owner: null, state: null, mcp: [] },
      { platform: 'linux', readProcesses: async () => new Map() },
    );
    expect(legacy).toMatchObject({ processes: null, reason: 'runtime_unavailable' });
  });

  it('bounds the list and the command text', async () => {
    const f = fixture();
    f.setTable([
      ...f.rows,
      ...Array.from({ length: 70 }, (_, index) => ({
        pid: 1000 + index,
        parent: 200,
        elapsed: 100,
        command: `job-${index} ${'x'.repeat(300)}`,
      })),
    ]);
    const preflight = await f.compute();
    expect(preflight.processes).toHaveLength(64);
    expect(preflight.omitted).toBe(5 + 70 - 64);
    expect(preflight.processes!.every(({ command }) => command.length <= 200)).toBe(true);
  });
});

describe('process table parsing', () => {
  it('reads pid, parent, elapsed time and the full command line', () => {
    const table = parseProcessTable(
      [
        '    1     0 10-02:03:04 /sbin/init splash',
        '  100     1       01:05 sleep 600',
        'garbage',
        '  101   100    02:00:00 node  server.js',
      ].join('\n'),
    );
    expect([...table.values()]).toEqual([
      { pid: 1, parent: 0, elapsed: 871384, command: '/sbin/init splash' },
      { pid: 100, parent: 1, elapsed: 65, command: 'sleep 600' },
      { pid: 101, parent: 100, elapsed: 7200, command: 'node  server.js' },
    ]);
  });

  it('parses each elapsed form and refuses others', () => {
    expect(parseElapsed('00:07')).toBe(7);
    expect(parseElapsed('1:00:07')).toBe(3607);
    expect(parseElapsed('2-00:00:01')).toBe(172801);
    expect(parseElapsed('-')).toBeNull();
    expect(parseElapsed('7')).toBeNull();
  });

  it('reads the wrapped elapsed time ps prints for a process that has just started as zero', () => {
    // procps-ng 4.0.4 on Ubuntu 24.04, measured 2026-12-06: 49 of 400 new processes.
    const table = parseProcessTable(
      [
        '  100     1       01:05 sh -i',
        '  200   100 441077234-00:18:40 sleep 6011',
        '  201   100 36500-00:00:00 sleep 6012',
        '  202   100 36499-23:59:59 sleep 6013',
      ].join('\n'),
    );
    expect(table.get(200)).toEqual({ pid: 200, parent: 100, elapsed: 0, command: 'sleep 6011' });
    expect(table.get(201)?.elapsed).toBe(0);
    // A century is the bound: anything below it is taken as written.
    expect(table.get(202)?.elapsed).toBe(36500 * 86_400 - 1);
    // The literal reading stays available to callers that want it.
    expect(parseElapsed('441077234-00:18:40')).toBe(441077234 * 86_400 + 18 * 60 + 40);
  });
});

describe('command redaction', () => {
  it.each([
    ['tool --token abc123 run', 'tool --token [redacted] run'],
    ['tool --access-token=abc123', 'tool --access-token=[redacted]'],
    ['tool --client-secret abc123', 'tool --client-secret [redacted]'],
    ['tool --auth abc123', 'tool --auth [redacted]'],
    ['tool --passwd abc123', 'tool --passwd [redacted]'],
    ['tool -H "authorization:Basic abc123"', 'tool -H "authorization:[redacted]"'],
    ['tool --header Bearer abc123', 'tool --header Bearer [redacted]'],
    ['git clone https://user:abc123@host/repo', 'git clone https://[redacted]@host/repo'],
    [
      'API_KEY=abc123 db_password=abc123 node x',
      'API_KEY=[redacted] db_password=[redacted] node x',
    ],
    // Windows keeps the quotes of a command line, so a value may start with one.
    [
      'node.exe server.js --password="hunter2" TOKEN="xyz"',
      'node.exe server.js --password=[redacted] TOKEN=[redacted]',
    ],
    ['tool --api-key "abc def" run', 'tool --api-key [redacted] run'],
    ["tool --token 'abc def' run", 'tool --token [redacted] run'],
    ['tool "--password=hunter2" run', 'tool "--password=[redacted]" run'],
    ['tool "--password=abc def" run', 'tool "--password=[redacted]" run'],
    ['cmd /c "API_KEY=abc def" run', 'cmd /c "API_KEY=[redacted]" run'],
    // An escaped or doubled quote does not end a quoted value, and a value
    // whose quote never closes runs to the end of the line.
    ['tool --password="ab\\"cd efg" run', 'tool --password=[redacted] run'],
    ['tool -Password "a""b c" run', 'tool -Password [redacted] run'],
    ['tool --password="abc def', 'tool --password=[redacted]'],
    ['tool "--password=ab\\"cd efg" run', 'tool "--password=[redacted]" run'],
    ['tool "--password=abc def', 'tool "--password=[redacted]'],
    // Windows and PowerShell flag forms.
    ['tool --password:abc run', 'tool --password:[redacted] run'],
    ['tool /password:abc run', 'tool /password:[redacted] run'],
    ['tool /password=abc run', 'tool /password=[redacted] run'],
    ['tool -Password:abc run', 'tool -Password:[redacted] run'],
    ['tool "/password:abc def" run', 'tool "/password:[redacted]" run'],
    [
      `powershell -Command "$env:API_KEY='abc'; node x"`,
      `powershell -Command "$env:API_KEY=[redacted]; node x"`,
    ],
    [
      `powershell -Command "$env:API_KEY = 'abc'; node x"`,
      `powershell -Command "$env:API_KEY = [redacted]; node x"`,
    ],
    ['tool --pwd abc run', 'tool --pwd [redacted] run'],
    ['tool --pass abc run', 'tool --pass [redacted] run'],
    ['tool --header Bearer "abc def" run', 'tool --header Bearer [redacted] run'],
    ['tool -H Authorization: Bearer "abc def" run', 'tool -H Authorization: [redacted] run'],
    // An empty quoted value does not hide the next assignment.
    ['API_KEY=""authx=S3CR3T', 'API_KEY=[redacted]authx=[redacted]'],
    ["tool --token ''--token=S3CR3T", 'tool --token [redacted]--token=[redacted]'],
    ["API_KEY=''API_KEY=S3CR3T", 'API_KEY=[redacted]API_KEY=[redacted]'],
    // A scheme glued to text before it keeps that text.
    ['tool 1https://u:S3CR3T@h', 'tool 1https://[redacted]@h'],
    ['make watch', 'make watch'],
    ['vite --host 0.0.0.0 --port 5173', 'vite --host 0.0.0.0 --port 5173'],
    ['node --inspect=127.0.0.1:9229 x.js', 'node --inspect=127.0.0.1:9229 x.js'],
    [
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\my app\\server.js"',
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\my app\\server.js"',
    ],
    ['node server.js --port 3000', 'node server.js --port 3000'],
    ['node "C:\\tools\\server.js" --port "3000"', 'node "C:\\tools\\server.js" --port "3000"'],
  ])('%s', (command, redacted) => {
    expect(redactCommand(command)).toBe(redacted);
  });

  // It runs on the event loop once per listed process, so a long argument must
  // not take time that grows with its square. 32,767 characters is the longest
  // Windows command line. Before the fix the slowest of these took over half a
  // second, and a linear pass takes about a millisecond.
  it('takes linear time on the longest hostile command lines', () => {
    const fill = (unit: string, prefix = '') => (prefix + unit.repeat(32_767)).slice(0, 32_767);
    const inputs = [
      fill('a'),
      fill('0123456789abcdef'),
      fill('key'),
      fill('key', ' --'),
      fill('key', '"'),
      fill('key', "'"),
      fill('key', '$env:'),
      fill(' --key'),
      fill('"key'),
      fill('a://'),
    ];
    for (const input of inputs) {
      const start = performance.now();
      redactCommand(input);
      expect(performance.now() - start, input.slice(0, 12)).toBeLessThan(100);
    }
  });
});

describe('MCP server matching', () => {
  it('matches the configured arguments at the end of the command line', () => {
    const server = { command: 'npx', args: ['-y', '@scope/server'] };
    expect(matchesMcpServer('npx -y @scope/server', server)).toBe(true);
    expect(matchesMcpServer('/usr/bin/node /usr/lib/npx-cli.js -y @scope/server', server)).toBe(
      true,
    );
    expect(matchesMcpServer('npx -y @scope/server-other', server)).toBe(false);
    expect(matchesMcpServer('sleep 600', server)).toBe(false);
  });

  it('matches a server without arguments by its executable name only', () => {
    const server = { command: '/opt/bin/mcp-server', args: [] };
    expect(matchesMcpServer('/opt/bin/mcp-server', server)).toBe(true);
    expect(matchesMcpServer('mcp-server --flag', server)).toBe(true);
    expect(matchesMcpServer('sleep mcp-server', server)).toBe(false);
  });
});

const READ = Date.parse('2026-12-09T12:00:00.000Z');

function windowsProcess(
  pid: number,
  ppid: number,
  name: string,
  commandLine: string | null,
  createdAtMs: number | null,
  executablePath: string | null = null,
): WindowsProcess {
  return {
    pid,
    ppid,
    name,
    command: name.replace(/\.exe$/i, '').toLowerCase(),
    commandLine,
    createdAtMs,
    executablePath,
  };
}

/** PE subsystems by image path: 2 for a GUI programme, 3 for a console one. */
const NODE_IMAGE = 'C:\\Program Files\\nodejs\\node.exe';
const EDITOR_IMAGE = 'C:\\Program Files\\Editor\\editor.exe';
const SUBSYSTEMS: Record<string, number> = { [NODE_IMAGE]: 3, [EDITOR_IMAGE]: 2 };

/** Claude's status line in the encoded form a user folder with a space needs. */
const STATUS_LINE = windowsShellCommand(
  [
    'C:\\Users\\a b\\node.exe',
    'C:\\Users\\a b\\.puddle\\helpers\\puddle-hooks-v1.mjs',
    'puddle-statusline.mjs',
  ],
  { SystemRoot: 'C:\\Windows' },
);

function windowsFixture() {
  const f = fixture();
  const ago = (seconds: number) => READ - seconds * 1000;
  const list = [
    windowsProcess(4, 0, 'System', null, null),
    windowsProcess(
      4100,
      900,
      'node.exe',
      '"C:\\Program Files\\nodejs\\node.exe" C:\\npm\\claude-code\\cli.js --resume ref',
      ago(600),
    ),
    windowsProcess(
      4102,
      4100,
      'bash.exe',
      '"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"',
      ago(300),
    ),
    // The hidden console a windowless child gets is never background work.
    windowsProcess(4103, 4102, 'conhost.exe', 'conhost.exe 0xffffffff -ForceV1', ago(300)),
    // Older than its recorded parent: an earlier holder of pid 4102 started it,
    // before either terminal was.
    windowsProcess(4140, 4102, 'node.exe', 'node.exe stale.js', ago(700)),
    // The status line, through a shell, then PowerShell, the dispatcher and the helper.
    windowsProcess(
      4110,
      4100,
      'cmd.exe',
      `C:\\WINDOWS\\system32\\cmd.exe /d /s /c "${STATUS_LINE}"`,
      ago(1),
    ),
    windowsProcess(4111, 4110, 'powershell.exe', STATUS_LINE, ago(1)),
    windowsProcess(
      4112,
      4111,
      'node.exe',
      '"C:\\Users\\a b\\node.exe" "C:\\Users\\a b\\.puddle\\helpers\\puddle-hooks-v1.mjs" puddle-statusline.mjs',
      ago(1),
    ),
    windowsProcess(
      4113,
      4112,
      'node.exe',
      'node.exe "C:\\Users\\a b\\.puddle\\helpers\\puddle-statusline.mjs"',
      ago(1),
    ),
    // A hook in exec form.
    windowsProcess(
      4120,
      4100,
      'node.exe',
      '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\a\\.puddle\\helpers\\puddle-hooks-v1.mjs puddle-turn.mjs',
      ago(1),
    ),
    windowsProcess(4200, 900, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe"', ago(600)),
    windowsProcess(
      4201,
      4200,
      'python.exe',
      '"C:\\Python312\\python.exe" -m http.server 8000',
      ago(120),
    ),
    // A recycled pid's orphan and its child: both older than root 4200.
    windowsProcess(4130, 4200, 'node.exe', 'node.exe old-server.js', ago(900)),
    windowsProcess(4131, 4130, 'node.exe', 'node.exe old-worker.js', ago(800)),
    windowsProcess(9999, 900, 'explorer.exe', 'C:\\WINDOWS\\Explorer.EXE', ago(9000)),
  ];
  f.state.terminals.splice(
    0,
    3,
    { ...f.state.terminals[0]!, pid: 4100 },
    { ...f.state.terminals[1]!, pid: 4200 },
    { ...f.state.terminals[2]!, pid: 4300 },
  );
  let table = list;
  let now = READ + 1_000;
  const read = vi.fn(async () => windowsProcessRows(table, now));
  const subsystem = vi.fn(async (path: string) => SUBSYSTEMS[path] ?? null);
  return {
    ...f,
    list,
    read,
    subsystem,
    setList(next: WindowsProcess[]) {
      table = next;
    },
    later(ms: number) {
      now += ms;
    },
    compute(options: { stateReadAtMs?: number; consoles?: PreflightOptions['consoles'] } = {}) {
      return computeMigrationPreflight(
        {
          session: f.session,
          owner: f.owner,
          state: f.state,
          mcp: [],
          stateReadAtMs: options.stateReadAtMs ?? READ,
        },
        {
          platform: 'win32',
          readProcesses: read,
          subsystem,
          ...(options.consoles !== undefined && { consoles: options.consoles }),
        },
      ).then((value) => migrationPreflightSchema.parse(value));
    },
  };
}

describe('migration preflight on a Windows host', () => {
  it('lists background work below each live terminal, leaving helpers, console hosts and recycled pids out', async () => {
    const f = windowsFixture();
    const preflight = await f.compute();
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(preflight).toMatchObject({ busy: false, reason: null, omitted: 0 });
    expect(preflight.processes).toEqual([
      {
        pid: 4102,
        term: 'agent',
        command: 'bash -c "npm run dev"',
        kind: 'process',
        elapsed_seconds: 301,
      },
      {
        pid: 4201,
        term: 'shell-1',
        command: 'python -m http.server 8000',
        kind: 'process',
        elapsed_seconds: 121,
      },
    ]);
  });

  it('finds nothing to stop below an idle owner', async () => {
    const f = windowsFixture();
    f.setList(f.list.filter(({ pid }) => [4, 4100, 4200, 9999].includes(pid)));
    expect(await f.compute()).toMatchObject({ processes: [], reason: null, busy: false });
  });

  // R1 of the long chat run: a command's `\n` was shown as `/n`.
  it('shows each command as Windows reports it, backslashes and quotes kept, and keeps the fingerprint', async () => {
    const f = windowsFixture();
    const original = (await f.compute()).fingerprint;
    const commands = [
      [
        4170,
        'node.exe',
        `"C:\\Program Files\\nodejs\\node.exe" -e "require('node:fs').appendFileSync('out.txt', 'line\\n')"`,
        `node -e "require('node:fs').appendFileSync('out.txt', 'line\\n')"`,
      ],
      [
        4171,
        'cmd.exe',
        'C:\\WINDOWS\\system32\\cmd.exe /c "C:\\tools\\run all.bat" "D:\\data\\in" \\\\server\\share\\x',
        'cmd /c "C:\\tools\\run all.bat" "D:\\data\\in" \\\\server\\share\\x',
      ],
      [
        4172,
        'python.exe',
        `python.exe -c "print('a\\tb\\\\c')" C:\\Users\\a\\script.py`,
        `python -c "print('a\\tb\\\\c')" C:\\Users\\a\\script.py`,
      ],
    ] as const;
    f.setList([
      ...f.list,
      ...commands.map(([pid, name, line]) => windowsProcess(pid, 4200, name, line, READ - 1_000)),
    ]);
    const shown = await f.compute();
    expect(
      shown.processes
        ?.filter(({ pid }) => pid >= 4170 && pid <= 4172)
        .map(({ pid, command }) => [pid, command]),
    ).toEqual(commands.map(([pid, , , expected]) => [pid, expected]));
    // Young, so the reviewed impact is unchanged.
    expect(shown.fingerprint).toBe(original);
  });

  it('keeps the fingerprint while nothing changes, and changes it when a background command starts', async () => {
    const f = windowsFixture();
    const original = (await f.compute()).fingerprint;
    // Later ages and a new status line run change nothing.
    f.later(30_000);
    f.setList([
      ...f.list.filter(({ pid }) => pid < 4110 || pid > 4113),
      windowsProcess(4150, 4100, 'powershell.exe', STATUS_LINE, READ + 20_000),
    ]);
    expect((await f.compute()).fingerprint).toBe(original);
    f.setList([
      ...f.list,
      windowsProcess(4160, 4200, 'node.exe', 'node.exe watch.js', READ - 60_000),
    ]);
    expect((await f.compute()).fingerprint).not.toBe(original);
  });

  it('refuses a terminal root it cannot prove is the process the owner reported', async () => {
    const f = windowsFixture();
    const replace = (createdAtMs: number | null) =>
      f.setList(f.list.map((entry) => (entry.pid === 4200 ? { ...entry, createdAtMs } : entry)));
    // Created after the owner's state was read: another holder of the terminal's pid.
    replace(READ + 5_000);
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
    // Windows withholds its creation time.
    replace(null);
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
    // Gone from the table.
    f.setList(f.list.filter(({ pid }) => pid !== 4200));
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
  });

  it('bounds a terminal root by the time the owner was asked, not when it answered', async () => {
    const f = windowsFixture();
    // Pid 4200 was reused while the request was in flight: after it was sent, before the reply.
    f.setList(
      f.list.map((entry) => (entry.pid === 4200 ? { ...entry, createdAtMs: READ + 500 } : entry)),
    );
    let clock = READ;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const session = { ...f.session, agent_type: 'claude-code' } as Session;
      const preflights = new MigrationPreflights(
        {
          sessions: { get: () => session },
          accounts: { get: () => ({ id: 1 }) },
          adapters: {
            get: () => {
              throw new Error('no adapter');
            },
          },
          runtimes: { ownerOf: () => f.owner },
          runtimeControls: {
            inspect: async () => {
              clock = READ + 1_000;
              return f.state;
            },
          },
        } as unknown as ConstructorParameters<typeof MigrationPreflights>[0],
        { platform: 'win32', readProcesses: f.read },
      );
      expect(await preflights.inspect(SESSION, () => true)).toMatchObject({
        processes: null,
        reason: 'inspection_failed',
      });
    } finally {
      now.mockRestore();
    }
  });

  it("refuses when a console programme started during a terminal's life has lost its parent", async () => {
    const f = windowsFixture();
    // `cmd /c start /b node server.js` in a terminal, then cmd exited: Windows
    // never re-parents the server, which stays on the terminal's console.
    f.setList([
      ...f.list,
      windowsProcess(4170, 4169, 'node.exe', 'node.exe server.js', READ - 60_000, NODE_IMAGE),
    ]);
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
    expect(f.subsystem).toHaveBeenCalledWith(NODE_IMAGE);
    // Its recorded parent's pid now names a younger process.
    f.setList([
      ...f.list,
      windowsProcess(4171, 4173, 'node.exe', 'node.exe server.js', READ - 60_000, NODE_IMAGE),
      windowsProcess(4173, 4200, 'node.exe', 'node.exe new.js', READ - 30_000, NODE_IMAGE),
    ]);
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
    // An image Windows does not show could be a console one.
    f.setList([
      ...f.list,
      windowsProcess(4172, 4169, 'tool.exe', 'tool.exe serve', READ - 60_000, null),
    ]);
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
  });

  it("does not count an orphan no terminal's console can hold", async () => {
    const f = windowsFixture();
    f.setList([
      ...f.list,
      // A GUI programme, which a stop never ends.
      windowsProcess(4180, 4179, 'editor.exe', 'editor.exe notes.md', READ - 60_000, EDITOR_IMAGE),
      // Started before either terminal was.
      windowsProcess(4181, 4179, 'node.exe', 'node.exe old.js', READ - 3_600_000, NODE_IMAGE),
      // Puddle's own hook helper.
      windowsProcess(
        4182,
        4179,
        'node.exe',
        `"${NODE_IMAGE}" C:/Users/a/.puddle/helpers/puddle-hooks-v1.mjs puddle-turn.mjs`,
        READ - 1_000,
        NODE_IMAGE,
      ),
    ]);
    const preflight = await f.compute();
    expect(preflight).toMatchObject({ reason: null });
    expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4102, 4201]);
  });

  it('refuses rather than reading the images of many orphans', async () => {
    const f = windowsFixture();
    f.setList([
      ...f.list,
      ...Array.from({ length: 17 }, (_, index) =>
        windowsProcess(5000 + index, 4999, 'editor.exe', 'editor.exe', READ - 60_000, null),
      ),
    ]);
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
    expect(f.subsystem).not.toHaveBeenCalled();
  });

  it('answers inspection_failed when the table cannot be read', async () => {
    const f = windowsFixture();
    f.read.mockRejectedValueOnce(new Error('The process table query timed out'));
    expect(await f.compute()).toMatchObject({ processes: null, reason: 'inspection_failed' });
  });

  describe('when the agent is a batch file that starts through cmd.exe', () => {
    /**
     * The agent terminal's root is the cmd.exe the launch made for a
     * `claude.cmd` that is not an npm shim (`viaCmd` in windows-spawn.ts),
     * and the agent itself is its child, with its own background work below.
     */
    const launched = (command = '"C:\\tools\\claude.cmd" --resume ref') => {
      const f = windowsFixture();
      const ago = (seconds: number) => READ - seconds * 1000;
      const agentRoot = windowsProcess(
        4100,
        900,
        'cmd.exe',
        `C:\\WINDOWS\\system32\\cmd.exe /d /s /c "${command}"`,
        ago(600),
      );
      const agent = windowsProcess(
        4101,
        4100,
        'node.exe',
        '"C:\\Program Files\\nodejs\\node.exe" "C:\\tools\\claude.mjs" --resume ref',
        ago(599),
        NODE_IMAGE,
      );
      const work = windowsProcess(
        4104,
        4101,
        'node.exe',
        'node.exe server.js',
        ago(120),
        NODE_IMAGE,
      );
      const table = [
        ...f.list.filter(
          ({ pid }) => ![4100, 4102, 4103, 4140, 4110, 4111, 4112, 4113, 4120].includes(pid),
        ),
        agentRoot,
        agent,
        work,
      ];
      f.setList(table);
      return { ...f, table };
    };

    it('lists the agent’s own background work but never the agent', async () => {
      const preflight = await launched().compute();
      expect(preflight.reason).toBeNull();
      expect(preflight.processes).toEqual([
        expect.objectContaining({ pid: 4104, term: 'agent', command: 'node server.js' }),
        expect.objectContaining({ pid: 4201, term: 'shell-1' }),
      ]);
    });

    it('leaves the agent out when its console names it too', async () => {
      const f = launched();
      const consoles = vi.fn(
        async () =>
          new Map([
            [4100, [{ pid: 4101, createdAtMs: READ - 599_000 }]],
            [4200, []],
          ]),
      );
      const preflight = await f.compute({ consoles });
      expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4104, 4201]);
    });

    /**
     * A batch file that starts a helper with `start /b` before the agent:
     * cmd.exe runs one line at a time, so the agent it waits on is its
     * newest child and the helper, which the stop ends too, is listed.
     */
    const withHelper = (helperBornSecondsAgo: number | null) => {
      const f = launched();
      const helper = windowsProcess(
        4105,
        4100,
        'node.exe',
        'node.exe sync-helper.js',
        helperBornSecondsAgo === null ? null : READ - helperBornSecondsAgo * 1000,
        NODE_IMAGE,
      );
      f.setList([...f.table, helper]);
      return f;
    };

    it('lists a helper the batch file started before the agent', async () => {
      const preflight = await withHelper(600).compute();
      expect(preflight.reason).toBeNull();
      expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4104, 4105, 4201]);
      expect(preflight.processes?.[1]).toMatchObject({ command: 'node sync-helper.js' });
    });

    it('lists the helper when it is on the console too', async () => {
      const consoles = vi.fn(
        async () =>
          new Map([
            [
              4100,
              [
                { pid: 4101, createdAtMs: READ - 599_000 },
                { pid: 4105, createdAtMs: READ - 600_000 },
              ],
            ],
            [4200, []],
          ]),
      );
      const preflight = await withHelper(600).compute({ consoles });
      expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4104, 4105, 4201]);
    });

    it('leaves no child out when it cannot tell which one is the agent', async () => {
      // Windows withholds the helper's creation time: both children are listed.
      const preflight = await withHelper(null).compute();
      expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4101, 4104, 4105, 4201]);
    });

    it('still lists what a batch file in a shell terminal runs', async () => {
      const f = launched();
      // Only the agent terminal's root stands in for the agent.
      f.setList([
        ...f.table.filter(({ pid }) => pid !== 4200),
        windowsProcess(
          4200,
          900,
          'cmd.exe',
          'C:\\WINDOWS\\system32\\cmd.exe /d /s /c ""C:\\tools\\dev.cmd" serve"',
          READ - 600_000,
        ),
      ]);
      expect((await f.compute()).processes?.map(({ pid }) => pid)).toEqual([4104, 4201]);
    });

    it('lists the children of a terminal session whose shell runs a batch file', async () => {
      const f = launched();
      f.session.kind = 'terminal';
      expect((await f.compute()).processes?.map(({ pid }) => pid)).toEqual([4101, 4104, 4201]);
    });
  });

  describe('with each terminal’s console read by the ConPTY helper', () => {
    /** `cmd /c start /b node server.js` in the agent terminal, cmd since exited, and a hidden child of it. */
    const ORPHAN = windowsProcess(
      4170,
      4169,
      'node.exe',
      'node.exe server.js',
      READ - 60_000,
      NODE_IMAGE,
    );
    const WORKER = windowsProcess(
      4176,
      4170,
      'node.exe',
      'node.exe worker.js',
      READ - 50_000,
      NODE_IMAGE,
    );
    const members = (
      agent: Array<{ pid: number; createdAtMs: number }>,
    ): NonNullable<PreflightOptions['consoles']> =>
      vi.fn(
        async () =>
          new Map([
            [4100, agent],
            [4200, []],
          ]),
      );

    // R2 of the long chat run: the table's worker starts while the consoles are
    // read, and the snapshot still begins after them.
    it('starts the process table worker before reading the consoles, and reads the table after them', async () => {
      const f = windowsFixture();
      const order: string[] = [];
      const consoles = members([]);
      const preflight = await computeMigrationPreflight(
        { session: f.session, owner: f.owner, state: f.state, mcp: [], stateReadAtMs: READ },
        {
          platform: 'win32',
          prepareProcesses: () => order.push('prepare'),
          consoles: async (...args) => {
            order.push('consoles');
            return consoles(...args);
          },
          readProcesses: async () => {
            order.push('table');
            return f.read();
          },
          subsystem: f.subsystem,
        },
      );
      expect(order).toEqual(['prepare', 'consoles', 'table']);
      expect(preflight.reason).toBeNull();
      // Nothing is live, so nothing is prepared or read.
      order.length = 0;
      f.session.status = 'exited';
      await computeMigrationPreflight(
        { session: f.session, owner: null, state: null, mcp: [] },
        {
          platform: 'win32',
          prepareProcesses: () => order.push('prepare'),
          readProcesses: async () => {
            order.push('table');
            return f.read();
          },
        },
      );
      expect(order).toEqual([]);
    });

    it('lists a console programme whose launcher exited, and what it started, by name', async () => {
      const f = windowsFixture();
      f.setList([...f.list, ORPHAN, WORKER]);
      // The console also names a child the walk finds: it is listed once.
      const consoles = members([
        { pid: 4170, createdAtMs: READ - 60_000 },
        { pid: 4102, createdAtMs: READ - 300_000 },
      ]);
      const preflight = await f.compute({ consoles });
      expect(preflight.reason).toBeNull();
      expect(preflight.processes).toEqual([
        expect.objectContaining({ pid: 4102, term: 'agent' }),
        {
          pid: 4170,
          term: 'agent',
          command: 'node server.js',
          kind: 'process',
          elapsed_seconds: 61,
        },
        expect.objectContaining({ pid: 4176, term: 'agent', command: 'node worker.js' }),
        expect.objectContaining({ pid: 4201, term: 'shell-1' }),
      ]);
      // Exact, so no image is read for the orphan rule.
      expect(f.subsystem).not.toHaveBeenCalled();
    });

    it('never refuses for an orphan elsewhere on the machine', async () => {
      const f = windowsFixture();
      f.setList([
        ...f.list,
        ORPHAN,
        // Windows withholds this one's image.
        windowsProcess(4172, 4169, 'tool.exe', 'tool.exe serve', READ - 60_000, null),
        ...Array.from({ length: 17 }, (_, index) =>
          windowsProcess(5000 + index, 4999, 'helper.exe', 'helper.exe', READ - 60_000, null),
        ),
      ]);
      const preflight = await f.compute({ consoles: members([]) });
      expect(preflight).toMatchObject({ reason: null });
      expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4102, 4201]);
      expect(f.subsystem).not.toHaveBeenCalled();
    });

    it('falls back on the orphan rule when the helper cannot tell a console', async () => {
      const f = windowsFixture();
      f.setList([...f.list, ORPHAN]);
      const silent = vi.fn(async () => null);
      expect(await f.compute({ consoles: silent })).toMatchObject({
        processes: null,
        reason: 'inspection_failed',
      });
      expect(silent).toHaveBeenCalledOnce();
      const broken = vi.fn(() => Promise.reject(new Error('helper broke')));
      expect(await f.compute({ consoles: broken })).toMatchObject({
        processes: null,
        reason: 'inspection_failed',
      });
      // Without that orphan, the fallback still lists the walk.
      f.setList(f.list);
      expect((await f.compute({ consoles: silent })).processes?.map(({ pid }) => pid)).toEqual([
        4102, 4201,
      ]);
    });

    it('refuses when a terminal root has gone, before reading the table', async () => {
      const f = windowsFixture();
      const consoles = vi.fn(async () => 'root_gone' as const);
      expect(await f.compute({ consoles })).toMatchObject({
        processes: null,
        reason: 'inspection_failed',
      });
      expect(f.read).not.toHaveBeenCalled();
    });

    it('reads the consoles first, bounding each live root by when the owner was asked', async () => {
      const f = windowsFixture();
      const order: string[] = [];
      f.read.mockImplementationOnce(async () => {
        order.push('table');
        return windowsProcessRows(f.list, READ + 1_000);
      });
      const consoles = vi.fn(async () => {
        order.push('consoles');
        return new Map([
          [4100, []],
          [4200, []],
        ]);
      });
      await f.compute({ consoles });
      expect(order).toEqual(['consoles', 'table']);
      // The exited shell-2 is not asked about.
      expect(consoles).toHaveBeenCalledWith([4100, 4200], READ + 100);
    });

    it('leaves out a member that has exited before the table was read', async () => {
      const f = windowsFixture();
      const consoles = members([{ pid: 4190, createdAtMs: READ - 60_000 }]);
      const preflight = await f.compute({ consoles });
      expect(preflight).toMatchObject({ reason: null });
      expect(preflight.processes?.map(({ pid }) => pid)).toEqual([4102, 4201]);
    });

    // The stop ends what the helper held, whatever the table says of its pid:
    // a creation time read through CIM can differ (an hour across a daylight
    // saving change), Windows can withhold it, or the pid can have been reused.
    it.each([
      ['a creation time that differs from the helper’s', READ - 59_000],
      ['no creation time', null],
    ])(
      'lists a member whose table row has %s, by pid and without its command',
      async (_, createdAtMs) => {
        const f = windowsFixture();
        f.setList([...f.list, { ...ORPHAN, createdAtMs }, WORKER]);
        const consoles = members([{ pid: 4170, createdAtMs: READ - 60_000 }]);
        const review = await f.compute({ consoles });
        expect(review.reason).toBeNull();
        const listed = review.processes?.find(({ pid }) => pid === 4170);
        expect(listed).toMatchObject({
          pid: 4170,
          term: 'agent',
          command: UNREAD_COMMAND,
          kind: 'process',
        });
        expect(listed?.elapsed_seconds).toBeGreaterThanOrEqual(60);
        // Nothing is taken from a row that may be another process's.
        expect(review.processes?.map(({ pid }) => pid)).toEqual([4102, 4170, 4201]);
        // It blocks as a long-lived process, and stays the same on the recheck.
        expect((await f.compute({ consoles: members([]) })).fingerprint).not.toBe(
          review.fingerprint,
        );
        f.later(30_000);
        const recheck = await f.compute({ consoles, stateReadAtMs: READ + 30_000 });
        expect(recheck.fingerprint).toBe(review.fingerprint);
      },
    );

    it('keeps the fingerprint across the review and the recheck while nothing changes', async () => {
      const f = windowsFixture();
      f.setList([...f.list, ORPHAN]);
      const consoles = members([{ pid: 4170, createdAtMs: READ - 60_000 }]);
      const review = await f.compute({ consoles });
      f.later(30_000);
      const recheck = await f.compute({ consoles, stateReadAtMs: READ + 30_000 });
      expect(recheck.fingerprint).toBe(review.fingerprint);
      // Without the orphan on the console the reviewed impact differs.
      expect((await f.compute({ consoles: members([]) })).fingerprint).not.toBe(review.fingerprint);
    });
  });

  it('recognises the encoded status line as a Puddle helper wherever it is embedded', () => {
    expect(STATUS_LINE).toMatch(/-EncodedCommand [A-Za-z0-9+/]+=*$/);
    expect(STATUS_LINE).not.toContain('puddle-statusline.mjs');
    expect(isManagedHelperCommand(STATUS_LINE)).toBe(true);
    expect(isManagedHelperCommand(`cmd /d /s /c "${STATUS_LINE}"`)).toBe(true);
    const other = windowsShellCommand(['C:\\a b\\tool.exe', 'serve'], {
      SystemRoot: 'C:\\Windows',
    });
    expect(isManagedHelperCommand(other)).toBe(false);
  });
});
