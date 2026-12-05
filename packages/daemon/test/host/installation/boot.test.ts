import { expect, it } from 'vitest';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';

const boot = 'a1234567-b123-c123-d123-e12345678901';
it.each(['linux', 'darwin'] as const)(
  'reads only a bounded kernel UUID on %s',
  async (platform) => {
    const options = {
      platform,
      linux: () => boot.toUpperCase() + '\n',
      darwin: async () => boot.toUpperCase() + '\n',
    };
    expect(await readHostBootIdentity(options)).toBe(boot);
    for (const value of [
      '',
      '12345',
      '0'.repeat(36),
      '00000000-0000-0000-0000-000000000000',
      `${boot}\n${boot}`,
      ' '.repeat(129) + boot,
    ])
      expect(
        await readHostBootIdentity({ platform, linux: () => value, darwin: async () => value }),
      ).toBeNull();
  },
);

it('leaves unavailable identity unknown without falling back to a clock or PID', async () => {
  // A platform with no kernel boot identity reader (win32 has one since stage 2, S2-7).
  expect(await readHostBootIdentity({ platform: 'freebsd' })).toBeNull();
  expect(
    await readHostBootIdentity({
      platform: 'win32',
      win32: async () => {
        throw new Error('reg.exe blocked');
      },
    }),
  ).toBeNull();
  expect(
    await readHostBootIdentity({
      platform: 'linux',
      linux: () => {
        throw new Error('unavailable');
      },
    }),
  ).toBeNull();
  expect(
    await readHostBootIdentity({
      platform: 'darwin',
      darwin: async () => {
        throw new Error('timeout');
      },
    }),
  ).toBeNull();
});

const machineGuid = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const guidKey = String.raw`HKLM\SOFTWARE\Microsoft\Cryptography`;
const bootKey = String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters`;
const missing = 'ERROR: The system was unable to find the specified registry key or value.';

/** Answers as `reg.exe query <key> /v <value>` prints, for the two values the reader asks. */
const registry =
  (guid: string | null, bootId: string | null, guidType = 'REG_SZ', bootType = 'REG_DWORD') =>
  async (key: string, value: string) => {
    const [expected, type, data] =
      value === 'MachineGuid' ? [guidKey, guidType, guid] : [bootKey, bootType, bootId];
    expect(value).toMatch(/^(MachineGuid|BootId)$/);
    expect(key).toBe(expected);
    if (data === null) throw new Error(missing);
    return `\r\n${key}\r\n    ${value}    ${type}    ${data}\r\n\r\n`;
  };

it('derives a stable Windows boot UUID from MachineGuid and BootId only', async () => {
  const read = (guid: string | null, bootId: string | null, guidType?: string, bootType?: string) =>
    readHostBootIdentity({ platform: 'win32', win32: registry(guid, bootId, guidType, bootType) });
  const first = await read(machineGuid, '0xc5');
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await read(machineGuid, '0xc5')).toBe(first);
  // The GUID's case and the counter's hex case do not change the identity.
  expect(await read(machineGuid.toUpperCase(), '0xC5')).toBe(first);
  // Another boot, or another installation, is another identity.
  expect(await read(machineGuid, '0xc6')).not.toBe(first);
  expect(await read('1f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0', '0xc5')).not.toBe(first);
  for (const [guid, bootId, guidType, bootType] of [
    [null, '0xc5'],
    [machineGuid, null],
    ['00000000-0000-0000-0000-000000000000', '0xc5'],
    ['not-a-guid', '0xc5'],
    [`${machineGuid}0`, '0xc5'],
    [machineGuid, 'c5'],
    [machineGuid, '0x'],
    [machineGuid, '0x100000000'],
    [machineGuid, '0xzz'],
    [machineGuid, '0xc5', 'REG_EXPAND_SZ'],
    [machineGuid, '0xc5', 'REG_SZ', 'REG_QWORD'],
    [machineGuid, '1700000000000', 'REG_SZ', 'REG_SZ'],
  ] as const)
    expect(await read(guid, bootId, guidType, bootType)).toBeNull();
  // A second value line, or an answer past its bound, is not evidence either.
  expect(
    await readHostBootIdentity({
      platform: 'win32',
      win32: async (key, value) =>
        (await registry(machineGuid, '0xc5')(key, value)) + `    ${value}    REG_DWORD    0x1\r\n`,
    }),
  ).toBeNull();
  expect(
    await readHostBootIdentity({
      platform: 'win32',
      win32: async (key, value) =>
        ' '.repeat(4097) + (await registry(machineGuid, '0xc5')(key, value)),
    }),
  ).toBeNull();
});

it.runIf(process.platform === 'win32')(
  'reads the same Windows boot identity twice from the registry',
  async () => {
    const first = await readHostBootIdentity();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await readHostBootIdentity()).toBe(first);
  },
);
