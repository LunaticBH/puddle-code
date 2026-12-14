import { afterEach, describe, expect, it } from 'vitest';
import { LoginAnswers } from '../../src/agents/accounts/login-answers.js';
import { clearBinaryCache } from '../../src/agents/binary.js';
import { AgentLaunchError } from '../../src/agents/launch-error.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * K23 review, finding 3: a sign-in check that cannot ask because the agent is
 * too old, or its version cannot be read, says so with a launch error. The
 * guard before a launch shows that message as it is (409
 * `agent_launch_failed`), never "its sign-in check did not answer", and keeps
 * the stored flag as it was. Any other failure still reads as no answer.
 */
const open: Fixture[] = [];
afterEach(() => {
  for (const f of open.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(error: Error) {
  clearBinaryCache();
  const f = fixture({
    adapter: {
      ...fakeAdapter(),
      checkLoggedIn: async () => {
        throw error;
      },
    },
    loginAnswers: new LoginAnswers(),
  });
  open.push(f);
  f.stores.accounts.setLoggedIn(f.ids.account, true);
  const create = () => f.service.create({ project_id: f.ids.project, account_id: f.ids.account });
  return { f, create };
}

describe('the guard before a launch, when the sign-in check could not ask', () => {
  it('shows a launch error from the check as it is, and creates nothing', async () => {
    const message = 'Antigravity CLI 1.5.27 is installed, and 1.5.28 or newer is needed.';
    const { f, create } = setup(new AgentLaunchError(message));
    const sessions = f.stores.sessions.list().length;
    await expect(create()).rejects.toMatchObject({
      status: 409,
      code: 'agent_launch_failed',
      message,
    });
    expect(f.stores.sessions.list()).toHaveLength(sessions);
    expect(f.stores.accounts.get(f.ids.account).logged_in).toBe(true);
  });

  it('still reads any other failure as a check that did not answer', async () => {
    const { create } = setup(new Error('OUTPUT-MARKER'));
    const error = await create().then(
      () => null,
      (e: unknown) => e as Error & { code?: string },
    );
    expect(error?.code).toBe('account_logged_out');
    expect(error?.message).toMatch(/did not answer/);
    expect(error?.message).not.toContain('OUTPUT-MARKER');
  });
});
