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
      get: () => undefined,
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

  // K26.1: automatic continue decides before any boot resume, a held session
  // is skipped with its mark kept, and the coordinator starts at the end.
  it('decides first, holds a session waiting for its reset and starts the coordinator last', async () => {
    const order: string[] = [];
    const takeRebootResume = vi.fn((runtimeId: string) => (runtimeId === 'r2' ? 's2' : null));
    await runBootPass(
      deps({
        runtimes: {
          rebootResumeCandidates: () => ['r1', 'r2'],
          takeRebootResume,
          unstartedHuddleSessions: () => new Set<string>(),
          get: ((id: string) => ({ active_session_id: id === 'r1' ? 's1' : 's2' })) as never,
        },
        service: {
          resume: vi.fn(async (id: string) => {
            order.push(`resume ${id}`);
            return {} as never;
          }),
        },
        interrupted: ['s1', 's3'],
        decide: async () => {
          order.push('decide');
        },
        held: (id) => id === 's1',
        started: () => order.push('started'),
      }),
    );
    expect(order).toEqual(['decide', 'resume s2', 'resume s3', 'started']);
    // The held session's mark was never taken.
    expect(takeRebootResume.mock.calls.map((call) => call[0])).toEqual(['r2']);
  });

  // Check finding 2: a promised continue is not an auto-resume. Automatic
  // continue decides and a held session keeps its mark whatever the automatic
  // resume setting is. Only the plain boot resumes wait for that setting.
  it('decides and holds with automatic resume off, and resumes nothing else', async () => {
    const decide = vi.fn(async () => {});
    const takeRebootResume = vi.fn(() => null);
    const resume = vi.fn(async () => ({}) as never);
    const started = vi.fn();
    await runBootPass(
      deps({
        autoResume: false,
        runtimes: {
          rebootResumeCandidates: () => ['r1', 'r2'],
          takeRebootResume,
          unstartedHuddleSessions: () => new Set<string>(),
          get: ((id: string) => ({ active_session_id: id === 'r1' ? 's1' : 's2' })) as never,
        },
        service: { resume },
        interrupted: ['s3'],
        decide,
        held: (id) => id === 's1',
        started,
      }),
    );
    expect(decide).toHaveBeenCalledTimes(1);
    // The held session's mark stays. The other is consumed unused.
    expect(takeRebootResume.mock.calls).toEqual([['r2', 'boot', false]]);
    expect(resume).not.toHaveBeenCalled();
    expect(started).toHaveBeenCalledTimes(1);
  });
});
