import { describe, expect, it, vi } from 'vitest';
import type { spawn } from 'node:child_process';
import { browserCommand, openBrowser } from '../../src/lib/serve/browser.js';

const url = 'http://127.0.0.1:7433/?token=a&next=b';

describe('browser opening', () => {
  it('keeps the POSIX openers and their options unchanged', () => {
    expect(browserCommand(url, 'darwin')).toEqual({
      bin: 'open',
      args: [url],
      options: { stdio: 'ignore', detached: true },
    });
    expect(browserCommand(url, 'linux')).toEqual({
      bin: 'xdg-open',
      args: [url],
      options: { stdio: 'ignore', detached: true },
    });
  });

  it('opens a Windows browser through rundll32, without cmd.exe and without hiding it', () => {
    const command = browserCommand(url, 'win32');
    expect(command.bin.toLowerCase()).toMatch(/[\\/]system32[\\/]rundll32\.exe$/);
    expect(command.args).toEqual(['url.dll,FileProtocolHandler', url]);
    // SW_HIDE would reach the browser: rundll32 has no console to hide.
    expect(command.options).toEqual({ stdio: 'ignore', detached: true });
    expect(command.options).not.toHaveProperty('windowsHide');
  });

  it('spawns the opener it describes, through an injected spawn', () => {
    const unref = vi.fn();
    const fake = vi.fn(() => ({ on: vi.fn(), unref }));
    expect(openBrowser(url, 'win32', fake as unknown as typeof spawn)).toBe(true);
    const command = browserCommand(url, 'win32');
    expect(fake).toHaveBeenCalledWith(command.bin, command.args, command.options);
    expect(unref).toHaveBeenCalled();
  });

  it('reports a spawn that throws as not opened', () => {
    const fake = vi.fn(() => {
      throw new Error('ENOENT');
    });
    expect(openBrowser(url, 'linux', fake as unknown as typeof spawn)).toBe(false);
  });
});
