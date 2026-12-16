import type { HistoryImport, HistoryImportReport } from '@puddle/shared';
import { Disclosure } from '../../../components/ui/disclosure';
import { endedSentence, reportText, type SkipGroup } from './import-text';

function Groups({
  title,
  groups,
  cut,
}: {
  title: string;
  groups: SkipGroup[];
  cut: string | null;
}) {
  if (groups.length === 0 && cut === null) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-fg">{title}</p>
      {groups.map((group) => (
        <Disclosure
          key={group.reason}
          data-archive-skip-group={group.reason}
          className="text-xs"
          summary={
            <span>
              <span className="tabular-nums text-fg">{group.count.toLocaleString('en-GB')}</span>{' '}
              {group.sentence}
            </span>
          }
        >
          <ul className="mt-1 flex flex-col gap-0.5 pl-5 font-mono text-2xs text-fg-muted">
            {group.entries.map((entry) => (
              <li key={`${entry.part}:${entry.index}`}>
                Part {entry.part}, chat {entry.index + 1}
                {entry.uuid ? `, ${entry.uuid}` : ''}
              </li>
            ))}
          </ul>
        </Disclosure>
      ))}
      {cut && <p className="text-xs text-fg-muted">{cut}</p>}
    </div>
  );
}

/** An ended import in plain words: a damaged export first, then what it did. */
export function ImportReport({
  ended,
  report,
}: {
  ended: HistoryImport;
  report: HistoryImportReport | null;
}) {
  const state = ended.state === 'running' ? 'failed' : ended.state;
  const text = report ? reportText(report) : null;
  return (
    <div data-archive-import-report="" className="flex flex-col gap-3 text-xs">
      {text && text.warnings.length > 0 && (
        <div data-archive-import-warnings="" className="flex flex-col gap-1 text-warning">
          {text.warnings.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      <p className="text-sm text-fg">{endedSentence(state, report?.error ?? ended.error)}</p>
      {text && (
        <>
          <p className="text-fg-secondary">
            {text.counts.map(([label, value], index) => (
              <span key={label}>
                {index > 0 && ', '}
                <span className="tabular-nums text-fg">{value.toLocaleString('en-GB')}</span>{' '}
                {label}
              </span>
            ))}
            . {text.archive}
          </p>
          {text.artifacts.length > 0 && (
            <div className="flex flex-col gap-0.5 text-fg-secondary">
              {text.artifacts.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          )}
          <Groups title="Skipped by the archive" groups={text.skipped} cut={text.skippedCut} />
          <Groups title="Not read from the export" groups={text.unread} cut={text.unreadCut} />
          <div className="flex flex-col gap-0.5 text-fg-muted">
            {text.members.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
