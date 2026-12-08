import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import { system32Path } from '@puddle/shared/node/platform';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { terminalCommandSpawn } from '../../src/sessions/terminal-command.js';
import { placement } from '../helpers/runtime-placement.js';
import {
  clients,
  fixtureCommand,
  launchOwner,
  prepare,
  terminal,
  waitForOwner,
  waitForSnapshot,
} from '../helpers/runtime-fixture.js';

/**
 * A command terminal in a real Windows runtime owner: the main PTY is the
 * inline Node wrapper (terminal-command.ts) in a ConPTY, handing over to
 * Windows PowerShell 5.1 as a session shell would (PowerShell 7 is not
 * needed). Windows only: POSIX command terminals keep their `/bin/sh` wrapper,
 * covered by the session and code terminal tests.
 */
describe.runIf(process.platform === 'win32')('Windows command terminals in a runtime owner', () => {
  it('runs the programme, reports 130 after Ctrl+C and hands over to the shell', async () => {
    const { home, launch, controller, directory } = prepare();
    const base = fixtureCommand(home);
    const powershell = system32Path(join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
    const spawn = terminalCommandSpawn(
      {
        cwd: home,
        commands: [
          {
            file: process.execPath,
            args: ['-e', "console.log('RUN_' + 'READY'); setInterval(() => {}, 1000)"],
          },
        ],
      },
      powershell,
      ['-NoLogo', '-NoProfile'],
      'win32',
      base.env,
    );
    launch.main = { ...base, file: spawn.file, args: spawn.args };
    atomicPrivateJson(join(directory, 'launch.json'), launch);
    const owner = launchOwner(home, launch.identity.runtime_id);
    await waitForOwner(owner, directory);
    const client = await RuntimeClient.open(home, launch, controller.record);
    clients.push(client);
    const generation = terminal(client.state).generation;
    const input = (data: string) =>
      client.request({
        placement: placement(client),
        t: 'input',
        term: 'agent',
        generation,
        source: 'human',
        data,
      });

    await waitForSnapshot(client, generation, 'RUN_READY');
    await input('\x03');
    await waitForSnapshot(client, generation, '[Process exited with status 130]');
    await input("Write-Output ('SHELL_' + 'READY')\r");
    const screen = await waitForSnapshot(client, generation, 'SHELL_READY');
    // The programme ran once, and the banner came before it.
    expect(screen.match(/RUN_READY/g)).toHaveLength(1);
  });
});
