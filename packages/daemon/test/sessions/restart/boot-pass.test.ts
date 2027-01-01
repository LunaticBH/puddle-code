import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/http/errors.js';
import { runBootPass, type BootPassDeps } from '../../../src/sessions/restart/boot-pass.js';

/**
 * The boot pass alone, with fake stores (account switching K26.1 and K26.3).
 * `reboot-resume.test.ts` runs it against the real stores and session service.
 */
function deps(overrides: Partial<BootPassDeps> = {}): BootPassDeps {
  return {
    runtimes: {
      rebootResumeCandidates: () => [],
      takeRebootResume: () => null,
      unstartedHuddleSessions: () => new Set<string>(),
    },
    service: { resume: vi.fn(async () => ({}) as never) },
    hostBootId: 'boot',
    autoResume: true,
    interrupted: [],
    autoResumeIds: () => [],
    warn: () => {},
    ...overrides,
  };
}

describe('the boot pass', () => {
  it('offers the kept continue message, at boot, without acting for the owner', async () => {
    const resume = vi.fn(async () => ({}) as never);
    await runBootPass(deps({ service: { resume }, interrupted: ['s1'] }));
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith('s1', { continuePending: true, atBoot: true });
  });

  // Section 13.8, finding 8: a message the host can never carry must not keep
  // the session from coming back. The second launch drops it.
  it('resumes once more with the restart note when the host refuses the message itself', async () => {
    const resume = vi.fn(async (_id: string, options?: { continuePending?: boolean }) => {
      if (options?.continuePending) throw ApiError.badRequest('invalid_continue_prompt', 'refused');
      return {} as never;
    });
    await runBootPass(deps({ service: { resume }, interrupted: ['s1'] }));
    expect(resume.mock.calls.map((call) => call[1])).toEqual([
      { continuePending: true, atBoot: true },
      undefined,
    ]);
  });

  it('never tries again after any other refusal', async () => {
    const resume = vi.fn(async () => {
      throw ApiError.conflict('conversation_live', 'live');
    });
    await runBootPass(deps({ service: { resume }, interrupted: ['s1'] }));
    expect(resume).toHaveBeenCalledTimes(1);
  });
});
