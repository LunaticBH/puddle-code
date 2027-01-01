import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEFAULT_AUTO_CONTINUE_TEMPLATE } from '@puddle/shared';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import { waitFor } from '../../helpers/daemon-fixtures.js';
import { ClaudeTranscriptBuilder } from '../../helpers/claude-transcript.js';
import {
  SWITCH_GATE,
  SWITCH_GATED,
  continueTranscript,
} from '../../helpers/runtime-continue-adapter.js';
import { liveMigration } from '../../helpers/runtime-migration-daemon.js';
import {
  attempts,
  expectFakeClaudeFirst,
  failTurnAtLimit,
  fakeClaude,
  launches,
  ownerLaunch,
} from '../../helpers/auto-continue-daemon.js';

const WINDOWS = process.platform === 'win32';

/**
 * K26 (P2 of the second check): a crash cuts off an automatic switch after it
 * stored the target account and recorded its marker, before the target's
 * launch recorded its intent (crash rows S3 and S4). The source had already
 * stopped. The next daemon on the same home continues the chat once on the
 * target with the kept continue message, records no second marker, and
 * clears the switch record.
 */
it('continues once on the target with the kept message after a crash cuts off a switch', async () => {
  await liveMigration(
    async (h) => {
      const { f, fetchJson, request, source, target, session } = h;
      expectFakeClaudeFirst(f.home);
      const settings = await fetchJson(`/api/profiles/${f.profile.id}/settings`, 'PATCH', {
        autoContinue: true,
      });
      expect(settings.ok, JSON.stringify(settings.value)).toBe(true);
      // The conversation as Claude left it, dated before the switch, so the
      // boot check can show that it did not move on.
      const chat = new ClaudeTranscriptBuilder(session.id);
      chat.user('Fix the build');
      await chat.write(continueTranscript(source.config_dir, session.id));
      const original = f.runtimes.ownerOf(session.id)!;
      writeFileSync(join(target.config_dir, SWITCH_GATE), '');

      await failTurnAtLimit(h);
      await waitFor(() => existsSync(join(target.config_dir, SWITCH_GATED)), 30_000);
      // The daemon stands still at the target's launch, before its intent.
      const row = () =>
        f.db.prepare('SELECT * FROM sessions WHERE id = ?').get(session.id) as {
          account_id: number;
          continue_pending: string | null;
          continue_switch: string | null;
        };
      expect(row().account_id).toBe(target.id);
      expect(row().continue_pending).toBe(DEFAULT_AUTO_CONTINUE_TEMPLATE);
      expect(row().continue_switch).not.toBeNull();
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
      expect(f.runtimes.selectedOwner(session.id)?.runtime_id).toBe(original.runtime_id);
      expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toHaveLength(1);
      const owners = f.runtimes.releaseReferences().length;
      const started = launches(f.home).length;

      await h.crashAndRestart(() => rmSync(join(target.config_dir, SWITCH_GATE)));

      // One new owner, on the target, resuming the chat with the kept message.
      await waitFor(() => f.runtimes.ownerOf(session.id) !== null, 30_000);
      const replacement = f.runtimes.ownerOf(session.id)!;
      expect(replacement.runtime_id).not.toBe(original.runtime_id);
      expect(replacement.account_id).toBe(target.id);
      expect(ownerLaunch(h)).toMatchObject({
        config_dir: target.config_dir,
        resume_ref: session.id,
        prompt: DEFAULT_AUTO_CONTINUE_TEMPLATE,
      });
      await waitFor(() => existsSync(join(target.config_dir, `${session.id}.launch-args.json`)));
      expect(readRuntimeJson(join(target.config_dir, `${session.id}.launch-args.json`))).toEqual({
        args: ['--resume', session.id, DEFAULT_AUTO_CONTINUE_TEMPLATE],
        resumed: true,
      });
      if (WINDOWS) {
        await waitFor(() => launches(f.home).length === started + 1, 20_000);
        expect(launches(f.home).slice(started)).toEqual([
          ['--resume', session.id, DEFAULT_AUTO_CONTINUE_TEMPLATE],
        ]);
      }
      // The message was consumed with that launch, and the record is gone.
      expect(row()).toMatchObject({ continue_pending: null, continue_switch: null });
      expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toHaveLength(1);
      await waitFor(() => attempts(h)[0]?.outcome === 'switched', 10_000);
      expect(attempts(h)).toEqual([{ outcome: 'switched', target_account_id: target.id }]);
      // Nothing launched a second time, on either account.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(f.runtimes.releaseReferences()).toHaveLength(owners + 1);
      if (WINDOWS) expect(launches(f.home)).toHaveLength(started + 1);
      expectFakeClaudeFirst(f.home);
      await request(`/api/sessions/${session.id}/kill`);
    },
    { agentType: 'runtime-continue-test', path: (home) => fakeClaude(home) },
  );
}, 150_000);
