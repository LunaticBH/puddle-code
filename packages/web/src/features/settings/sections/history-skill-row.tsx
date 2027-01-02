import { useQueryClient } from '@tanstack/react-query';
import { Switch } from '../../../components/ui/switch';
import {
  historySkillReportKey,
  useHistorySkillReport,
} from '../../../lib/queries/history-skill-queries';
import { usePatchProfileSettings, useProfileSettings } from '../../../lib/queries/queries';
import { toastError } from '../../../lib/transport/errors';
import { cn } from '../../../lib/utils';
import { SettingRow } from '../parts';
import { HISTORY_SKILL_COPY, historySkillLines, historySkillOffered } from './history-skill';

import type { PeerProtocol } from '@puddle/shared';
/**
 * "Let Claude search past chats" (fork 94, memory and history M14b):
 * the `historySkill` switch, with a short line under it for each Claude account
 * where Puddle could not add or remove its skill. The switch shows from the
 * settings the section already reads, never waiting for the report. Account
 * lines show only from a settled report whose `enabled` matches the switch,
 * and appear or go with no motion, as the parity panel's lines do (T21).
 */
export function HistorySkillRow({
  profileId,
  protocol,
  remote,
}: {
  profileId: string | undefined;
  protocol: PeerProtocol | null | undefined;
  remote: boolean;
}) {
  const offered = historySkillOffered(protocol, remote);
  const qc = useQueryClient();
  const settings = useProfileSettings(profileId);
  const patch = usePatchProfileSettings(profileId ?? '');
  const report = useHistorySkillReport(profileId, offered);
  // Before settings load the value is unknown, and showing it as off would be false.
  if (!offered || !settings.data) return null;

  const enabled = settings.data.historySkill === true;
  const quiet = patch.isPending || report.isFetching;
  const lines = quiet ? [] : historySkillLines(report.data, report.isError, enabled);
  return (
    <SettingRow
      label={HISTORY_SKILL_COPY.label}
      description={enabled ? HISTORY_SKILL_COPY.on : HISTORY_SKILL_COPY.off}
      htmlFor="history-skill"
      detail={
        <div
          aria-live="polite"
          data-history-skill-lines=""
          className="mt-0.5 flex flex-col gap-0.5 empty:mt-0"
        >
          {lines.map((line) => (
            <p
              key={line.key}
              data-history-skill-line={line.state ?? line.key}
              data-account-id={line.accountId}
              className={cn('text-xs', line.tone === 'warning' ? 'text-warning' : 'text-fg-muted')}
            >
              {line.text}
            </p>
          ))}
        </div>
      }
    >
      <Switch
        id="history-skill"
        checked={enabled}
        disabled={patch.isPending}
        onCheckedChange={(v) =>
          patch.mutate(
            { historySkill: v },
            {
              onError: (e) => {
                toastError(e);
                if (profileId === undefined) return;
                // This window only (T26): a failed toggle changed nothing another window was told of.
                void qc.invalidateQueries({ queryKey: historySkillReportKey(profileId) });
              },
            },
          )
        }
      />
    </SettingRow>
  );
}
