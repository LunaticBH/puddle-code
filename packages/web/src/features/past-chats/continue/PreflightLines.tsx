import type { HistoryContinuePreflight } from '@puddle/shared';
import { textAction } from '../../../components/ui/recipes';
import { cn } from '../../../lib/utils';
import { LineView } from './LineView';
import {
  TEXT,
  accountMismatch,
  artifactsKnown,
  continuedList,
  costExact,
  costFloor,
  launchLine,
  permissions,
  preflightFailure,
  roomFull,
  roomFullNoFigure,
  unknownLine,
  type Line,
  type LineContext,
} from './continue-text';

/** The preflight's read for the chosen account, as the form holds it. */
export type PreflightState =
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'failed'; error: unknown }
  | { kind: 'answered'; reply: HistoryContinuePreflight };

/** Ids of the lines that can hold Continue back, for its `aria-describedby`. */
export const LINE_IDS = {
  choose: 'continue-line-choose',
  pending: 'continue-line-pending',
  failed: 'continue-line-failed',
  launch: 'continue-line-launch',
  room: 'continue-line-room',
  running: 'continue-line-running',
  importing: 'continue-line-import',
} as const;

/** The fixed slots, in order (5.3). Each keeps a line's height while it is checked. */
const SLOTS = ['artifacts', 'cost', 'trust', 'permissions', 'room', 'launch'] as const;

const lineClass = 'min-h-[1lh] text-xs text-fg-secondary [overflow-wrap:anywhere]';

/**
 * What a continue of this chat with the chosen account would meet, in a
 * fixed order. Reads nothing itself: the form passes the preflight's state.
 * A failed or stopped check is said as such, never as a positive line.
 */
export function PreflightLines({
  state,
  ctx,
  accountLabel,
  projectName,
  otherShown,
  onCheckAgain,
}: {
  state: PreflightState;
  ctx: LineContext;
  /** A cached account label by id, or null. */
  accountLabel: (id: number) => string | null;
  /** A cached project name by id, or null. */
  projectName: (id: string) => string | null;
  /** The form already says another chat's continue is running. */
  otherShown: boolean;
  onCheckAgain: () => void;
}) {
  const checkAgain = (
    <button
      type="button"
      data-continue-check-again=""
      className={textAction}
      onClick={onCheckAgain}
    >
      {TEXT.check_again}
    </button>
  );
  if (state.kind === 'none') {
    return (
      <div data-continue-lines="none" className="flex flex-col gap-1">
        <p id={LINE_IDS.choose} className={lineClass}>
          {TEXT['line.choose_account']}
        </p>
        {SLOTS.slice(1).map((slot) => (
          <p key={slot} aria-hidden="true" className={lineClass} />
        ))}
      </div>
    );
  }
  if (state.kind === 'pending') {
    return (
      <div data-continue-lines="pending" className="flex flex-col gap-1">
        {SLOTS.map((slot, index) => (
          <p
            key={slot}
            id={index === 0 ? LINE_IDS.pending : undefined}
            className={cn(lineClass, 'text-fg-muted')}
          >
            {TEXT['line.checking']}
          </p>
        ))}
      </div>
    );
  }
  if (state.kind === 'failed') {
    return (
      <div data-continue-lines="failed" className="flex flex-col items-start gap-1">
        <p id={LINE_IDS.failed} role="alert" className={cn(lineClass, 'text-danger')}>
          <LineView line={preflightFailure(state.error, ctx)} />
        </p>
        {checkAgain}
      </div>
    );
  }
  const reply = state.reply;
  const lines: Array<{ key: string; id?: string; line: string | Line; tone?: string }> = [];
  const { artifacts, cost, folder_trust: trust, room, launch } = reply;
  lines.push({
    key: 'artifacts',
    line:
      artifacts.state === 'known'
        ? artifactsKnown(artifacts.counts)
        : unknownLine('artifacts', artifacts.reason),
  });
  lines.push({
    key: 'cost',
    line:
      cost.state === 'unknown'
        ? unknownLine('cost', cost.reason)
        : cost.complete
          ? costExact(cost.parts, cost.tokens)
          : costFloor(cost.parts, cost.tokens),
  });
  lines.push({
    key: 'trust',
    line:
      trust.state === 'trusted'
        ? TEXT['trust.trusted']!
        : trust.state === 'asks'
          ? TEXT['trust.asks']!
          : TEXT['trust.unknown']!,
  });
  lines.push({ key: 'permissions', line: permissions(reply.edit_paths) });
  if (room.state === 'full') {
    lines.push({
      key: 'room',
      id: LINE_IDS.room,
      tone: 'text-warning',
      line:
        room.room_bytes === null
          ? roomFullNoFigure(room.required_bytes)
          : roomFull(room.required_bytes, room.room_bytes),
    });
  } else if (room.state === 'unknown') {
    lines.push({ key: 'room', line: unknownLine('room', room.reason) });
  }
  if (launch.state === 'refused') {
    lines.push({
      key: 'launch',
      id: LINE_IDS.launch,
      tone: 'text-warning',
      line: launchLine(launch.code, { ...ctx, login: launch.login }),
    });
  }
  const imported = reply.import_account_id;
  if (imported.state === 'known' && imported.id !== null && imported.id !== reply.account_id) {
    lines.push({ key: 'mismatch', line: accountMismatch(accountLabel(imported.id)) });
  }
  const continued = reply.continued;
  if (continued.state === 'known' && continued.projects.length > 0) {
    lines.push({
      key: 'continued',
      line: continuedList(
        continued.projects.map((project) => ({
          id: project.project_id,
          name: projectName(project.project_id),
          created: project.created,
        })),
        continued.cut,
      ),
    });
  }
  if (reply.running && !otherShown) {
    lines.push({ key: 'running', id: LINE_IDS.running, line: TEXT['running.any']! });
  }
  if (reply.import_running) {
    lines.push({ key: 'import', id: LINE_IDS.importing, line: TEXT['import.running']! });
  }
  return (
    <div data-continue-lines="answered" className="flex flex-col items-start gap-1">
      {lines.map((entry) => (
        <p
          key={entry.key}
          id={entry.id}
          data-continue-line={entry.key}
          className={cn(lineClass, entry.tone)}
        >
          <LineView line={entry.line} />
        </p>
      ))}
      {checkAgain}
    </div>
  );
}
