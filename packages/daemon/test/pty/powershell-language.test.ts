import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { system32Path } from '@puddle/shared/node/platform';
import {
  PowerShellLanguageError,
  PowerShellLanguageGate,
  readPowerShellLanguageMode,
} from '../../src/pty/powershell-language.js';

const shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('PowerShellLanguageGate', () => {
  it('admits FullLanguage and asks each shell once', async () => {
    const asked: string[] = [];
    const gate = new PowerShellLanguageGate(async (path) => {
      asked.push(path);
      return 'FullLanguage';
    });
    await gate.require(shell);
    await gate.require(shell);
    await gate.require('D:\\pwsh\\pwsh.exe');
    expect(asked).toEqual([shell, 'D:\\pwsh\\pwsh.exe']);
  });

  it('refuses ConstrainedLanguage and any other mode clearly', async () => {
    for (const mode of ['ConstrainedLanguage', 'RestrictedLanguage', 'NoLanguage', '']) {
      const gate = new PowerShellLanguageGate(async () => mode);
      const refusal = gate.require(shell);
      await expect(refusal).rejects.toBeInstanceOf(PowerShellLanguageError);
      await expect(refusal).rejects.toThrow('Puddle needs PowerShell in FullLanguage mode');
    }
    await expect(
      new PowerShellLanguageGate(async () => 'ConstrainedLanguage').require(shell),
    ).rejects.toThrow(`${shell} runs in ConstrainedLanguage language mode (AppLocker or WDAC`);
  });

  it('refuses a launch whose probe failed, and asks again next time', async () => {
    let calls = 0;
    const gate = new PowerShellLanguageGate(async () => {
      calls++;
      if (calls === 1) throw new Error('spawn powershell.exe ENOENT');
      return 'FullLanguage';
    });
    await expect(gate.require(shell)).rejects.toThrow(
      `could not start ${shell}: spawn powershell.exe ENOENT`,
    );
    await gate.require(shell);
    expect(calls).toBe(2);
  });

  // This host runs PowerShell in FullLanguage mode; a host under WDAC would not.
  it.runIf(process.platform === 'win32')(
    'reads Windows PowerShell 5.1 on this host as FullLanguage',
    async () => {
      const powershell = system32Path(join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
      expect(await readPowerShellLanguageMode(powershell)).toBe('FullLanguage');
    },
    30_000,
  );
});
