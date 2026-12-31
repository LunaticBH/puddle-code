import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, openSync, readSync, closeSync } from 'node:fs';
import { promisify } from 'node:util';
import { system32Path } from '../environment.js';
import { WINDOWS_START_STALL_MS } from '../windows-start-bounds.js';

const execute = promisify(execFile);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const zeroUuid = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

/** The registry values a Windows boot identity derives from (`readHostBootIdentity`). */
const WINDOWS_BOOT_KEYS = {
  machineGuid: { key: 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', value: 'MachineGuid' },
  bootId: {
    key: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters',
    value: 'BootId',
  },
} as const;

/**
 * Prints one registry value as `reg.exe query` does. System32's reg.exe in
 * the 64-bit view by default, so a 32-bit process reads the same values.
 */
export type WindowsRegistryQuery = (key: string, value: string) => Promise<string>;

/**
 * Bound on one `reg.exe query` of the boot identity. A Windows runtime
 * owner's launch and its start fail without the identity, and starting a
 * programme on Windows was seen to stall for up to 16.2 s (docs/engineering/host/windows-native.md,
 * decision 8), so the bound allows a stalled start. It was 3 s. The macOS
 * read keeps its own 3 s.
 */
export const WINDOWS_BOOT_QUERY_MS = WINDOWS_START_STALL_MS;

const queryRegistry: WindowsRegistryQuery = async (key, value) => {
  const result = await execute(system32Path('reg.exe'), ['query', key, '/v', value, '/reg:64'], {
    timeout: WINDOWS_BOOT_QUERY_MS,
    maxBuffer: 4096,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.stderr) throw new Error('Registry inspection failed');
  return result.stdout;
};

/** The single `<name> <type> <data>` line of a `reg.exe query /v <name>` answer, else null. */
function registryData(output: string, name: string, type: string): string | null {
  if (output.length > 4096) return null;
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.toLowerCase().startsWith(`${name.toLowerCase()} `));
  if (lines.length !== 1) return null;
  const fields = lines[0]!.split(/\s+/);
  if (fields.length !== 3 || fields[0]!.toLowerCase() !== name.toLowerCase()) return null;
  return fields[1] === type ? fields[2]! : null;
}

/**
 * This Windows boot, as a UUID derived from two values the kernel and setup
 * issue: `MachineGuid`, unique to the installation, and the memory manager's
 * `BootId`, a per-machine counter it raises at every boot. Neither is a
 * clock. Null when either is missing, malformed or the GUID is zero.
 */
async function windowsBootIdentity(query: WindowsRegistryQuery): Promise<string | null> {
  const { machineGuid, bootId } = WINDOWS_BOOT_KEYS;
  const [guidOutput, bootOutput] = await Promise.all([
    query(machineGuid.key, machineGuid.value),
    query(bootId.key, bootId.value),
  ]);
  const guid = registryData(guidOutput, machineGuid.value, 'REG_SZ');
  const boot = registryData(bootOutput, bootId.value, 'REG_DWORD');
  if (guid === null || boot === null) return null;
  if (!uuid.test(guid) || zeroUuid.test(guid)) return null;
  if (!/^0x[0-9a-f]{1,8}$/i.test(boot)) return null;
  const counter = Number.parseInt(boot.slice(2), 16);
  const hash = createHash('sha256')
    .update(`puddle-windows-boot\0${guid.toLowerCase()}\0${counter}`)
    .digest();
  // An RFC 9562 version 8 (custom) UUID from the first 16 bytes.
  hash[6] = (hash[6]! & 0x0f) | 0x80;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Kernel-issued boot identity only. Timestamps and process ids cannot prove a reboot. */
export async function readHostBootIdentity(
  options: {
    platform?: NodeJS.Platform;
    linux?: () => string;
    darwin?: () => Promise<string>;
    /** Stands in for `reg.exe query` on win32 (tests). */
    win32?: WindowsRegistryQuery;
  } = {},
): Promise<string | null> {
  try {
    const platform = options.platform ?? process.platform;
    let value: string;
    if (platform === 'linux') {
      value = (
        options.linux ??
        (() => {
          const fd = openSync(
            '/proc/sys/kernel/random/boot_id',
            constants.O_RDONLY | constants.O_NOFOLLOW,
          );
          try {
            const bytes = Buffer.alloc(128);
            const length = readSync(fd, bytes, 0, bytes.length, null);
            if (length === bytes.length) throw new Error('Kernel boot identity exceeds its limit');
            return bytes.subarray(0, length).toString('ascii');
          } finally {
            closeSync(fd);
          }
        })
      )();
    } else if (platform === 'darwin') {
      value = await (
        options.darwin ??
        (async () => {
          // windows-hide-exempt: macOS only (sysctl)
          const result = await execute('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {
            timeout: 3000,
            maxBuffer: 128,
            encoding: 'utf8',
          });
          if (result.stderr) throw new Error('Kernel boot identity inspection failed');
          return result.stdout;
        })
      )();
    } else if (platform === 'win32') {
      const derived = await windowsBootIdentity(options.win32 ?? queryRegistry);
      if (derived === null) return null;
      value = derived;
    } else return null;
    if (value.length > 128 || !uuid.test(value.trim()) || zeroUuid.test(value.trim())) return null;
    return value.trim().toLowerCase();
  } catch {
    // Unknown remains unknown; callers must never substitute time or a cached id.
    return null;
  }
}
