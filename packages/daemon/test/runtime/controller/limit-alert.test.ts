import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentNotification, NotificationContent } from '@puddle/shared';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { AutoContinueStore } from '../../../src/db/stores/auto-continue.js';
import { RuntimeNotifications } from '../../../src/runtime/controller/notifications.js';
import { WRAP_UP_MAX_MS } from '../../../src/sessions/migration/auto-continue.js';
import { LimitAlerts } from '../../../src/sessions/migration/limit-alert.js';
import { LIMIT_NOTIFICATION_BODY } from '../../../src/sessions/notification-content.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * K3 (continuity fix F6 b): the usage limit notification (desktop, live web and
 * phone push, all one `agent-notification`) is held while automatic continue
 * decides that limit, dropped when it switched, and delivered once with the
 * reason when it refused or failed. With automatic continue off, or no other
 * account to move to, it goes out at once as before. A held alert keeps the
 * five-minute freshness rule: one that becomes stale is dropped, never sent.
 */

type Fixture = ReturnType<typeof runtimeDatabase>;
const open: Array<{ f: Fixture; notifier?: RuntimeNotifications }> = [];
afterEach(async () => {
  for (const { f, notifier } of open.splice(0)) {
    notifier?.close();
    await f.reconciler.close();
    f.db.close();
  }
});

const MINUTE = 60_000;

function limited(
  options: {
    autoContinue?: boolean;
    secondAccount?: boolean;
    /** How long ago the attention and the limit were observed. */
    attentionAgoMs?: number;
    limitAgoMs?: number;
    /** The hold's clock, for an alert that turns stale while held. */
    now?: () => number;
  } = {},
) {
  const f = runtimeDatabase('interactive');
  const entry: { f: Fixture; notifier?: RuntimeNotifications } = { f };
  open.push(entry);
  const accounts = new AccountStore(f.db);
  if (options.secondAccount ?? true)
    accounts.create({
      profile_id: f.profile.id,
      agent_type: f.account!.agent_type,
      label: 'second',
      config_dir: `${f.home}-second`,
      skip_permissions_default: false,
    });
  if (options.autoContinue ?? true) f.profiles.patchSettings(f.profile.id, { autoContinue: true });
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
    .run(f.binding.runtime_id);
  f.sessions.setStatus(f.session.id, 'waiting_input');
  const segment = f.binding.active_segment_id!;
  const ago = (ms = 0) => new Date(Date.now() - ms).toISOString();
  const limitId = randomUUID();
  f.db.transaction(() => {
    f.reconciler.attention.observe(f.binding.runtime_id, 1, f.session.id, {
      id: randomUUID(),
      segment_id: segment,
      reason: 'waiting_input',
      created_at: ago(options.attentionAgoMs),
    });
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, {
      id: limitId,
      segment_id: segment,
      observed_at: ago(options.limitAgoMs),
      source: 'hook',
    });
  })();
  const store = new AutoContinueStore(f.db);
  const row = {
    runtimeId: f.binding.runtime_id,
    limitId,
    sessionId: f.session.id,
    accountId: f.account!.id,
    source: 'hook' as const,
    observedAt: ago(options.limitAgoMs),
  };
  const watched = new Set<string>();
  const alerts = new LimitAlerts({
    store,
    sessions: f.sessions,
    accounts,
    profiles: f.profiles,
    watching: (id) => watched.has(id),
    ...(options.now ? { now: options.now } : {}),
  });
  const emitted: AgentNotification[] = [];
  entry.notifier = new RuntimeNotifications({
    store: f.reconciler.attention,
    runtimes: f.runtimes,
    sessions: f.sessions,
    accounts,
    reconciler: f.reconciler,
    ready: () => true,
    content: async (session): Promise<NotificationContent> => ({
      title: 'Fix the build',
      body: session.limit_reached_at ? LIMIT_NOTIFICATION_BODY : 'Waiting for your input',
      project: session.project_id,
      session: session.id,
    }),
    limitAlerts: alerts,
    emit: (event) => emitted.push(event),
  });
  const flush = () => entry.notifier!.flush();
  const pending = () => f.reconciler.attention.pending().length;
  return { f, store, row, alerts, watched, emitted, flush, pending };
}

describe('the limit notification while automatic continue decides', () => {
  it('goes out at once, as before, when automatic continue is off', async () => {
    const { emitted, flush, pending } = limited({ autoContinue: false });
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([LIMIT_NOTIFICATION_BODY]);
    expect(pending()).toBe(0);
  });

  it('goes out at once when there is no other account to move to', async () => {
    const { emitted, flush } = limited({ secondAccount: false });
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('is held, unclaimed, while the limit is undecided or switching', async () => {
    const { store, row, emitted, flush, pending } = limited();
    await flush();
    expect(emitted).toEqual([]);
    expect(pending()).toBe(1);
    expect(store.claim(row, 'switching', 2)).toBe(true);
    await flush();
    expect(emitted).toEqual([]);
    expect(pending()).toBe(1);
  });

  it('is dropped once the switch worked: the chat marker is the only trace', async () => {
    const { store, row, emitted, flush, pending } = limited();
    store.claim(row, 'switching', 2);
    store.settle(row, 'switched');
    await flush();
    expect(emitted).toEqual([]);
    expect(pending()).toBe(0);
  });

  it('waits for the switch watch before dropping, and tells a failure it reported', async () => {
    const { f, store, row, alerts, watched, emitted, flush, pending } = limited();
    store.claim(row, 'switching', 2);
    store.settle(row, 'switched');
    watched.add(f.session.id);
    await flush();
    expect(emitted).toEqual([]);
    expect(pending()).toBe(1);
    // The target ended at once (K2): the watch records the attempt failed.
    alerts.explain(row, 'The other account ended right after it started.');
    store.fail(row);
    watched.clear();
    // The session moved on meanwhile: it no longer waits on the first owner.
    f.sessions.setStatus(f.session.id, 'exited');
    await flush();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.content!.body).toContain(
      'Usage limit reached. The other account ended right after it started.',
    );
    expect(emitted[0]!.content!.body).not.toContain('Choose Continue on');
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('is delivered once with the reason when automatic continue refused', async () => {
    const { store, row, alerts, emitted, flush } = limited();
    alerts.explain(row, 'No other account is signed in with capacity left.');
    store.claim(row, 'no_target');
    await flush();
    await flush();
    expect(emitted).toHaveLength(1);
    const body = emitted[0]!.content!.body;
    expect(body).toMatch(
      /^Usage limit reached\. Puddle did not move it to another account\. No other account is signed in with capacity left\./,
    );
    expect(body.length).toBeLessThanOrEqual(256);
  });

  it('says which limit was reached when the agent named its model (K19)', async () => {
    const { store, row, alerts, emitted, flush } = limited();
    alerts.explain(row, 'No other account is signed in with capacity left for Fable.', 'Fable');
    store.claim(row, 'no_target');
    await flush();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.content!.body).toMatch(
      /^Fable limit reached\. Puddle did not move it to another account\. No other account is signed in with capacity left for Fable\./,
    );
  });

  it('says which limit was reached when a move failed (K19)', async () => {
    const { store, row, alerts, emitted, flush } = limited();
    alerts.explain(row, 'The move failed.', 'Fable');
    store.claim(row, 'switching', 2);
    store.settle(row, 'failed');
    await flush();
    expect(emitted[0]!.content!.body).toBe('Fable limit reached. The move failed.');
  });

  it('names a reason from the outcome alone after a restart lost the wording', async () => {
    const { store, row, emitted, flush } = limited();
    store.claim(row, 'blocked');
    await flush();
    expect(emitted[0]!.content!.body).toContain('Puddle did not move it');
  });

  it('is dropped, never sent late, once a held alert is older than five minutes', async () => {
    const { store, row, emitted, flush, pending } = limited({ attentionAgoMs: 6 * MINUTE });
    await flush();
    expect(emitted).toEqual([]);
    expect(pending()).toBe(0);
    store.claim(row, 'no_target');
    await flush();
    expect(emitted).toEqual([]);
  });

  it('stops holding once the wrap-up bound has passed since the limit', async () => {
    const { emitted, flush } = limited({ limitAgoMs: WRAP_UP_MAX_MS + MINUTE });
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([LIMIT_NOTIFICATION_BODY]);
  });

  it('tells a failure after the stop cleared the held alert, once, with the reason', async () => {
    const { f, store, row, alerts, emitted, flush, pending } = limited();
    await flush();
    expect(pending()).toBe(1);
    store.claim(row, 'switching', 2);
    // The switch stopped the first owner, which clears its attention and its limit.
    f.reconciler.attention.observe(f.binding.runtime_id, 2, f.session.id, null);
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    await flush();
    expect(emitted).toEqual([]);
    // The launch on the other account failed after the stop.
    alerts.explain(row, 'The move failed.');
    store.settle(row, 'failed');
    await flush();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.session).toBe(f.session.id);
    expect(emitted[0]!.content!.body).toBe('Usage limit reached. The move failed.');
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('tells a target that ended at once after the stop cleared the alert (K2)', async () => {
    const { f, store, row, alerts, watched, emitted, flush } = limited();
    await flush();
    store.claim(row, 'switching', 2);
    f.reconciler.attention.observe(f.binding.runtime_id, 2, f.session.id, null);
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    store.settle(row, 'switched');
    watched.add(f.session.id);
    await flush();
    expect(emitted).toEqual([]);
    alerts.explain(row, 'The other account ended right after it started.');
    store.fail(row);
    watched.clear();
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([
      'Usage limit reached. The other account ended right after it started.',
    ]);
  });

  it('forgets a held alert the stop cleared once its switch worked', async () => {
    const { f, store, row, emitted, flush } = limited();
    await flush();
    store.claim(row, 'switching', 2);
    f.reconciler.attention.observe(f.binding.runtime_id, 2, f.session.id, null);
    store.settle(row, 'switched');
    await flush();
    store.fail(row);
    await flush();
    expect(emitted).toEqual([]);
  });

  it('never tells a cleared held alert older than five minutes', async () => {
    const clock = { late: 0 };
    const { f, store, row, alerts, emitted, flush } = limited({
      attentionAgoMs: 4 * MINUTE,
      now: () => Date.now() + clock.late,
    });
    await flush();
    store.claim(row, 'switching', 2);
    f.reconciler.attention.observe(f.binding.runtime_id, 2, f.session.id, null);
    alerts.explain(row, 'The move failed.');
    store.settle(row, 'failed');
    clock.late = 2 * MINUTE;
    await flush();
    expect(emitted).toEqual([]);
  });

  // K3 review: the hold follows automatic continue's own eligibility, so it
  // never holds a limit the coordinator will not decide.
  it('goes out at once for a limit automatic continue will not decide', async () => {
    const { f, emitted, flush } = limited();
    // The session row names another account than the owner's binding, which
    // the coordinator never acts on.
    const other = new AccountStore(f.db).list().find((account) => account.label === 'second')!;
    f.db.prepare('UPDATE sessions SET account_id = ? WHERE id = ?').run(other.id, f.session.id);
    await flush();
    // The session projection no longer shows that limit, so the wording is the
    // plain waiting one: what matters is that it went out, not held.
    expect(emitted).toHaveLength(1);
  });

  it('goes out, plain, before an undecided held alert would turn stale', async () => {
    const clock = { late: 0 };
    const { emitted, flush, pending } = limited({
      attentionAgoMs: 4 * MINUTE,
      now: () => Date.now() + clock.late,
    });
    await flush();
    expect(emitted).toEqual([]);
    expect(pending()).toBe(1);
    // Automatic continue still waits for a long turn to wrap up.
    clock.late = MINUTE - 20_000;
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([LIMIT_NOTIFICATION_BODY]);
  });

  it('goes out at once when a held limit is recorded as expired', async () => {
    const { store, row, emitted, flush } = limited();
    await flush();
    expect(emitted).toEqual([]);
    store.claim(row, 'expired');
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([LIMIT_NOTIFICATION_BODY]);
  });

  // K4: one limit is told at most once, whichever way its hold ends.
  it('never tells a held limit again with the reason after it went out plain near staleness', async () => {
    const clock = { late: 0 };
    const { store, row, alerts, emitted, flush, pending } = limited({
      attentionAgoMs: 4 * MINUTE,
      now: () => Date.now() + clock.late,
    });
    await flush();
    expect(emitted).toEqual([]);
    // Still undecided half a minute before the freshness rule: it goes out plain.
    clock.late = MINUTE - 20_000;
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([LIMIT_NOTIFICATION_BODY]);
    expect(pending()).toBe(0);
    // Automatic continue then refuses, inside the five minutes.
    alerts.explain(row, 'No other account is signed in with capacity left.');
    store.claim(row, 'no_target');
    await flush();
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('never tells a held limit again after it went out plain when the other account left', async () => {
    const { f, store, row, alerts, emitted, flush } = limited();
    await flush();
    expect(emitted).toEqual([]);
    // The only other account goes away: nothing to move to, so it goes out plain.
    f.db.prepare("DELETE FROM accounts WHERE label = 'second'").run();
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([LIMIT_NOTIFICATION_BODY]);
    alerts.explain(row, 'No other account is signed in with capacity left.');
    store.claim(row, 'no_target');
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('tells one limit exactly once on every way its hold ends', async () => {
    // Held, then refused: once, with the reason.
    const refused = limited();
    await refused.flush();
    refused.alerts.explain(refused.row, 'Refused.');
    refused.store.claim(refused.row, 'blocked');
    await refused.flush();
    await refused.flush();
    expect(refused.emitted).toHaveLength(1);
    // Held, then switched and failed after the stop: once, with the reason.
    const failed = limited();
    await failed.flush();
    failed.store.claim(failed.row, 'switching', 2);
    failed.f.reconciler.attention.observe(
      failed.f.binding.runtime_id,
      2,
      failed.f.session.id,
      null,
    );
    failed.store.settle(failed.row, 'failed');
    await failed.flush();
    await failed.flush();
    expect(failed.emitted).toHaveLength(1);
    // Held, then switched: none, the chat marker is the trace.
    const switched = limited();
    await switched.flush();
    switched.store.claim(switched.row, 'switching', 2);
    switched.store.settle(switched.row, 'switched');
    await switched.flush();
    await switched.flush();
    expect(switched.emitted).toHaveLength(0);
    // Held while switching until stale: none, never sent late.
    const clock = { late: 0 };
    const stale = limited({ attentionAgoMs: 4 * MINUTE, now: () => Date.now() + clock.late });
    await stale.flush();
    stale.store.claim(stale.row, 'switching', 2);
    stale.f.reconciler.attention.observe(stale.f.binding.runtime_id, 2, stale.f.session.id, null);
    await stale.flush();
    clock.late = 2 * MINUTE;
    stale.store.settle(stale.row, 'failed');
    await stale.flush();
    await stale.flush();
    expect(stale.emitted).toHaveLength(0);
  });

  // K4 review: the held alert is the same attention whichever limit is open
  // when it goes out, so a plain delivery forgets it under every limit.
  it('never tells a held alert again once it went out plain after its limit closed', async () => {
    const { f, store, row, alerts, emitted, flush, pending } = limited();
    await flush();
    expect(emitted).toEqual([]);
    // The switch fails while the attention is still pending...
    store.claim(row, 'switching', 2);
    alerts.explain(row, 'The move failed.');
    store.settle(row, 'failed');
    // ...and the limit closes before the next pass, so that pass finds no
    // open limit and delivers the attention plain.
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    await flush();
    await flush();
    expect(pending()).toBe(0);
    expect(emitted).toHaveLength(1);
  });

  it('never tells a held alert again once it went out under a newer limit', async () => {
    const { f, store, row, alerts, emitted, flush } = limited();
    await flush();
    store.claim(row, 'switching', 2);
    alerts.explain(row, 'The move failed.');
    store.settle(row, 'failed');
    // A newer limit opens on the same attention, then closes, and the
    // attention goes out plain.
    const newer = randomUUID();
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, {
      id: newer,
      segment_id: f.binding.active_segment_id!,
      observed_at: new Date().toISOString(),
      source: 'screen',
    });
    await flush();
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('keeps a held alert a pause interrupted, and tells it once after the pause', async () => {
    const { f, store, row, alerts, emitted, flush, pending } = limited();
    await flush();
    expect(pending()).toBe(1);
    store.claim(row, 'switching', 2);
    f.reconciler.attention.observe(f.binding.runtime_id, 2, f.session.id, null);
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    alerts.explain(row, 'The move failed.');
    store.settle(row, 'failed');
    // Maintenance pauses the notifier while this pass is under way.
    const notifier = open.at(-1)!.notifier!;
    const pass = flush();
    const hold = notifier.pause();
    await pass;
    expect(emitted).toEqual([]);
    hold.release();
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual([
      'Usage limit reached. The move failed.',
    ]);
    await flush();
    expect(emitted).toHaveLength(1);
  });

  it('tells nothing once the notifier is closed', async () => {
    const { f, store, row, alerts, emitted, flush } = limited();
    await flush();
    store.claim(row, 'switching', 2);
    f.reconciler.attention.observe(f.binding.runtime_id, 2, f.session.id, null);
    alerts.explain(row, 'The move failed.');
    store.settle(row, 'failed');
    const notifier = open.at(-1)!.notifier!;
    const pass = flush();
    notifier.close();
    await pass;
    await flush();
    expect(emitted).toEqual([]);
  });

  it('leaves an ordinary waiting notification alone', async () => {
    const { f, emitted, flush } = limited();
    // The limit cleared (a new turn), so this attention is not about it.
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    await flush();
    expect(emitted.map((event) => event.content?.body)).toEqual(['Waiting for your input']);
  });
});
