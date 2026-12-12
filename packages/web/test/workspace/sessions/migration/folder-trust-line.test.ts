import { describe, expect, it } from 'vitest';
import {
  folderTrustLine,
  folderTrustSupported,
} from '../../../../src/features/workspace/sessions/migration/folder-trust-line';

/**
 * The Continue on dialog's folder trust line (28.70, SPEC §5, "Folder trust"):
 * whether the agent on the target account asks whether to trust the session's
 * folder after the switch. Its words come with the existing preflight, so the
 * dialog never waits for a read of its own.
 */
describe('the folder trust line of the Continue on dialog', () => {
  const base = { agent: 'claude-code', source: 'home', target: 'work', supported: true };

  it('keeps its room empty until the preflight answers on a host that sends it', () => {
    expect(folderTrustLine({ ...base, trust: undefined, answered: false })).toEqual({
      state: 'unknown',
      text: '',
    });
  });

  it('warns that the agent asks, and that the chat waits in the terminal until it is answered', () => {
    expect(folderTrustLine({ ...base, trust: 'asks', answered: true })).toEqual({
      state: 'asks',
      text: 'Claude Code will ask on work whether to trust this folder, and the chat waits in the terminal until it is answered.',
    });
  });

  it('says the answer goes with the chat when it is carried', () => {
    expect(folderTrustLine({ ...base, trust: 'carried', answered: true })).toEqual({
      state: 'carried',
      text: 'Your answer on home that this folder is trusted goes with the chat, so Claude Code does not ask on work.',
    });
  });

  it('says the target already trusts the folder', () => {
    expect(folderTrustLine({ ...base, trust: 'trusted', answered: true })).toEqual({
      state: 'trusted',
      text: 'Claude Code on work already trusts this folder.',
    });
  });

  it('names no agent it does not know', () => {
    expect(folderTrustLine({ ...base, agent: 'other', trust: 'asks', answered: true })?.text).toBe(
      'The agent will ask on work whether to trust this folder, and the chat waits in the terminal until it is answered.',
    );
  });

  it('says nothing on an older host, or when the answered review has no outlook', () => {
    expect(folderTrustLine({ ...base, supported: false, trust: undefined, answered: false })).toBe(
      null,
    );
    expect(folderTrustLine({ ...base, trust: undefined, answered: true })).toBeNull();
  });

  it('is supported from 28.70', () => {
    expect(folderTrustSupported({ major: 28, minor: 69 })).toBe(false);
    expect(folderTrustSupported({ major: 28, minor: 70 })).toBe(true);
    expect(folderTrustSupported(undefined)).toBe(false);
  });
});
