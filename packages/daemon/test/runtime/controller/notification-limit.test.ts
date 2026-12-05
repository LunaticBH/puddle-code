import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import type { AgentNotification, NotificationContent } from '@puddle/shared';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { RuntimeNotifications } from '../../../src/runtime/controller/notifications.js';
import {
  LIMIT_NOTIFICATION_BODY,
  LIMIT_ONLY_NOTIFICATION_BODY,
  notificationContent,
} from '../../../src/sessions/notification-content.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

type Fixture = ReturnType<typeof runtimeDatabase>;
const open: Array<{ f: Fixture; notifier?: RuntimeNotifications }> = [];
afterEach(async () => {
  for (const { f, notifier } of open.splice(0)) {
    notifier?.close();
    await f.reconciler.close();
    f.db.close();
  }
});

/**
 * A running owner whose session waits for input after a usage limit: the attention and the
 * limit rows are written together, as one reconciled owner state writes them.
 */
function limitedSession(secondAccount: boolean) {
  const f = runtimeDatabase('interactive');
  const entry: { f: Fixture; notifier?: RuntimeNotifications } = { f };
  open.push(entry);
  const accounts = new AccountStore(f.db);
  if (secondAccount)
    accounts.create({
      profile_id: f.profile.id,
      agent_type: f.account!.agent_type,
      label: 'second',
      config_dir: `${f.home}-second`,
      skip_permissions_default: false,
    });
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
    .run(f.binding.runtime_id);
  f.sessions.setStatus(f.session.id, 'waiting_input');
  const segment = f.binding.active_segment_id!;
  const now = new Date().toISOString();
  f.db.transaction(() => {
    f.reconciler.attention.observe(f.binding.runtime_id, 1, f.session.id, {
      id: randomUUID(),
      segment_id: segment,
      reason: 'waiting_input',
      created_at: now,
    });
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, {
      id: randomUUID(),
      segment_id: segment,
      observed_at: now,
      source: 'hook',
    });
  })();
  const emitted: AgentNotification[] = [];
  const deliver = async (
    content: ConstructorParameters<typeof RuntimeNotifications>[0]['content'],
  ) => {
    entry.notifier = new RuntimeNotifications({
      store: f.reconciler.attention,
      runtimes: f.runtimes,
      sessions: f.sessions,
      accounts,
      reconciler: f.reconciler,
      ready: () => true,
      content,
      emit: (event) => emitted.push(event),
    });
    await entry.notifier.flush();
    expect(emitted).toHaveLength(1);
    return emitted[0]!.content!;
  };
  const real = (session: Parameters<typeof notificationContent>[0]) =>
    notificationContent(session, 'waiting_input', {
      ptys: { notificationOutput: async () => 'Here is the plan.\n' },
      adapters: { get: () => undefined },
      accounts,
    } as unknown as Parameters<typeof notificationContent>[2]);
  return { f, deliver, real };
}

const failing = async (): Promise<NotificationContent> => {
  throw new Error('preview unavailable');
};

it.each([
  [true, LIMIT_NOTIFICATION_BODY],
  [false, LIMIT_ONLY_NOTIFICATION_BODY],
])(
  'delivers the limit body read from the store when the preview fails (second account=%s)',
  async (second, body) => {
    const { deliver } = limitedSession(second);
    expect((await deliver(failing)).body).toBe(body);
  },
);

it.each([
  [true, LIMIT_NOTIFICATION_BODY],
  [false, LIMIT_ONLY_NOTIFICATION_BODY],
])(
  'delivers the limit body through the real notification content (second account=%s)',
  async (second, body) => {
    const { deliver, real } = limitedSession(second);
    expect((await deliver((session) => real(session))).body).toBe(body);
  },
);
