import { describe, expect, it, vi } from 'vitest';
import { RemoteAccessControl } from '../../src/lib/host/remote-access.js';
import type { ExecOptions, Transport } from '../../src/lib/transport/transport.js';

// Settings → Remote & Sync polls the host's remote status (roadmap responsiveness L5). Each
// status asked the selected connector for its capabilities by starting it with --version. The
// frontend process now keeps the answer for the selected release tree, which is immutable, and
// asks again only when the selection changes.
const profile = 'a'.repeat(10);
const inspected = JSON.stringify({
  configured: false,
  enabled: false,
  connected: false,
  supervisor: null,
  devices: [],
});

function fixture() {
  const host = {
    selected: 'versions/0.4.0~1',
    version: 'frontend controls 2; maintenance grants 1',
  };
  const versions: string[] = [];
  const exec = vi.fn(async (command: string, _options?: ExecOptions) => {
    if (command.endsWith('--inspect')) return { code: 0, stdout: inspected, stderr: '' };
    if (command.endsWith('--admin')) return { code: 0, stdout: '{"enabled":true}', stderr: '' };
    // Plays the probe as a POSIX shell would: the cached selection skips --version.
    const known = /test "\$s" = '([^']*)'/.exec(command)?.[1];
    const unchanged = known !== undefined && host.selected !== '' && known === host.selected;
    if (!unchanged) versions.push(host.selected);
    return {
      code: 0,
      stdout: `selected ${host.selected}\n${unchanged ? 'unchanged' : host.version}\n`,
      stderr: '',
    };
  });
  const transport: Transport = {
    kind: 'ssh',
    label: 'owner@example.test',
    exec,
    readFile: async () => null,
    copyTo: async () => {},
    dispose() {},
  };
  return { host, versions, exec, control: new RemoteAccessControl(transport) };
}

describe('the remote status capability cache (responsiveness L5)', () => {
  it('asks the selected connector once and reuses its answer for that release', async () => {
    const { versions, exec, control } = fixture();
    for (let poll = 0; poll < 3; poll++)
      expect(await control.status(profile)).toMatchObject({
        availability: 'ready',
        canManageMaintenance: true,
      });
    expect(versions).toEqual(['versions/0.4.0~1']);
    // Still one probe and one inspection per status: the probe only skips starting node.
    expect(exec).toHaveBeenCalledTimes(6);
    expect(exec.mock.calls[2]![0]).toContain(`test "$s" = 'versions/0.4.0~1'`);
  });

  it('asks again when another release is selected, and keys on the new one', async () => {
    const { host, versions, control } = fixture();
    await control.status(profile);
    host.selected = 'versions/0.4.1~1';
    host.version = 'frontend controls 2';
    expect((await control.status(profile)).canManageMaintenance).toBe(false);
    await control.status(profile);
    expect(versions).toEqual(['versions/0.4.0~1', 'versions/0.4.1~1']);
  });

  it('gates host mutations on the cached answer too', async () => {
    const { versions, control } = fixture();
    await control.status(profile);
    await expect(
      control.request({ t: 'delete_registration' }, () => true, profile),
    ).rejects.toThrow('Upgrade the daemon');
    await control.request(
      { t: 'maintenance', id: crypto.randomUUID(), enabled: true },
      () => true,
      profile,
    );
    expect(versions).toEqual(['versions/0.4.0~1']);
  });

  it('never caches without a selection it can name safely', async () => {
    const { host, versions, exec, control } = fixture();
    for (const selected of ['', "versions/x'; rm -rf ~; '"]) {
      host.selected = selected;
      await control.status(profile);
      await control.status(profile);
    }
    expect(versions).toHaveLength(4);
    for (const [command] of exec.mock.calls) expect(command).not.toContain('rm -rf');
  });

  it('forgets the answer when the connector is gone or the probe fails', async () => {
    const { versions, exec, control } = fixture();
    await control.status(profile);
    exec.mockResolvedValueOnce({ code: 44, stdout: '', stderr: '' });
    expect((await control.status(profile)).availability).toBe('not_installed');
    await control.status(profile);
    exec.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' });
    await expect(control.status(profile)).rejects.toThrow('Host control is unavailable');
    await control.status(profile);
    expect(versions).toEqual(['versions/0.4.0~1', 'versions/0.4.0~1', 'versions/0.4.0~1']);
  });
});
