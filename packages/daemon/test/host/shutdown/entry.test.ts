import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { hostShutdownServicesResultSchema } from '@puddle/shared';
import { buildHostUpdateEntry } from '../../helpers/host-update-entry.js';

/**
 * The pinned helper, built as it ships, against a scripted `systemctl` on PATH in a
 * temporary home. No real service manager is reached and no process is signalled.
 */
it('stops the daemon service through the pinned helper and observes the attempt afterwards', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-shutdown-entry-')));
  try {
    const root = join(home, 'bin/versions/0.4.0~ABC123');
    const { entry, node } = await buildHostUpdateEntry(root);
    symlinkSync(root, join(home, 'bin/current'));
    writeFileSync(join(home, 'supervisor'), 'systemd', { mode: 0o600 });
    writeFileSync(join(home, 'runtime.json'), JSON.stringify({ port: 7434, pid: 424_242 }));
    const commands = join(home, 'commands');
    mkdirSync(commands);
    writeFileSync(
      join(commands, 'systemctl'),
      `#!${node}
const fs = require('node:fs'), path = require('node:path');
const home = process.env.PUDDLE_HOME, args = process.argv.slice(2);
const stopped = fs.existsSync(path.join(home, 'stopped'));
const log = (line) => fs.appendFileSync(path.join(home, 'supervisor.log'), line + '\\n');
const unit = args.at(-1);
if (args[1] === 'show' && args[2] === '--property=Version') console.log('Version=255');
else if (args[1] === 'cat' && unit === 'puddled.service') console.log('[Service]\\nExisting=yes');
else if (args.includes('--property=ExecStart')) {
  const wrapper = path.join(home, 'bin/current/puddled');
  console.log('{ path=' + wrapper + ' ; argv[]=' + wrapper + ' ; ignore_errors=no ; pid=0 }');
} else if (args[1] === 'show' && unit === 'puddled.service') {
  const values = {
    Id: 'puddled.service', LoadState: 'loaded',
    ActiveState: stopped ? 'inactive' : 'active', SubState: stopped ? 'dead' : 'running',
    MainPID: stopped ? '0' : '424242', InvocationID: 'a'.repeat(32),
    ControlGroup: '/user.slice/app.slice/puddled.service', NeedDaemonReload: 'no',
    CanStart: 'yes', CanStop: 'yes', Result: 'success',
  };
  const wanted = args[2].slice('--property='.length).split(',');
  console.log(wanted.map((key) => key + '=' + values[key]).join('\\n'));
} else if (args[1] === 'stop' && unit === 'puddled.service') {
  fs.writeFileSync(path.join(home, 'stopped'), '');
  log('stop');
} else if (args[1] === 'start' && unit === 'puddled.service') {
  fs.rmSync(path.join(home, 'stopped'));
  log('start');
} else process.exit(2);
`,
      { mode: 0o700 },
    );
    const env = {
      HOME: home,
      PUDDLE_HOME: home,
      PATH: `${commands}:/usr/bin:/bin`,
      LANG: 'en_US.UTF-8',
    };
    const invoke = (...args: string[]) =>
      promisify(execFile)(node, [entry, '--home', home, ...args], {
        windowsHide: true,
        env,
        timeout: 15_000,
      });
    const parse = (stdout: string) => hostShutdownServicesResultSchema.parse(JSON.parse(stdout));
    const rejected = {
      code: 1,
      stdout: '',
      stderr: 'The host shut down could not be inspected or completed\n',
    };
    await expect(invoke('--inspect-shutdown', '--attempt', 'not-an-id')).rejects.toMatchObject(
      rejected,
    );
    const attempt = randomUUID();
    expect(parse((await invoke('--inspect-shutdown', '--attempt', attempt)).stdout)).toMatchObject({
      refusal: null,
      journal: 'absent',
      connector: 'absent',
      daemon: 'running',
    });
    expect(existsSync(join(home, 'supervisor.log'))).toBe(false);
    expect(parse((await invoke('--stop-services', '--attempt', attempt)).stdout)).toMatchObject({
      refusal: null,
      journal: 'present',
      actions: [{ name: 'stop-daemon', state: 'finished' }],
      connector: 'absent',
      daemon: 'stopped',
    });
    expect(readFileSync(join(home, 'supervisor.log'), 'utf8')).toBe('stop\n');
    expect(parse((await invoke('--stop-services', '--attempt', attempt)).stdout)).toMatchObject({
      refusal: 'attempt_exists',
      daemon: 'stopped',
    });
    expect(readFileSync(join(home, 'supervisor.log'), 'utf8')).toBe('stop\n');
    // A withdrawal is only for a detached exit: on a service journal it only observes.
    expect(parse((await invoke('--withdraw-exit', '--attempt', attempt)).stdout)).toMatchObject({
      refusal: 'attempt_exists',
      actions: [{ name: 'stop-daemon', state: 'finished' }],
      daemon: 'stopped',
    });
    expect(readFileSync(join(home, 'supervisor.log'), 'utf8')).toBe('stop\n');
    // The next explicit start reports that no connector needed restoring.
    expect(JSON.parse((await invoke('--start-daemon')).stdout)).toEqual({
      connector_restore: 'none',
    });
    expect(readFileSync(join(home, 'supervisor.log'), 'utf8')).toBe('stop\nstart\n');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
