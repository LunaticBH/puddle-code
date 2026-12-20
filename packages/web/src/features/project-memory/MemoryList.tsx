import {
  PROJECT_MEMORY_UNAVAILABLE_LINES,
  type Account,
  type ProjectMemoryAgent,
  type ProjectMemoryFile,
  type ProjectMemoryList,
  type ProjectMemoryPlace,
} from '@puddle/shared';
import {
  MEMORY_LINES,
  fileMeta,
  notShownLine,
  notShownMoreLine,
  placeAccount,
  refusedLine,
} from './memory-text';

/**
 * The list half of the memory view (memory and history M18b): every place the
 * host returned, in wire order, with its kind, path and notes, and its files.
 * Presentational: the view owns the status line, Read again and the query.
 * Names are React text only. Places are apart by space, never boxed.
 */

/** A row's key among the kept drafts of this host, profile and project. */
export function memoryRowKey(placeId: string, name: string): string {
  return `${placeId}\u0000${name}`;
}

/** Only `.md` files are read (contract R3). */
export const opensAsMemoryText = (name: string) => /\.md$/i.test(name);

type Accounts = readonly Pick<Account, 'id' | 'label'>[];

export interface MemoryListProps {
  data: ProjectMemoryList;
  accounts: Accounts;
  /** Row keys (`memoryRowKey`) with unsaved text kept in this window. */
  kept: ReadonlySet<string>;
  /** Agent names from the cached agents list, or null when none is cached. */
  agentNames: ReadonlyMap<string, string> | null;
  /** The time `fileMeta` measures from, for a test. */
  now?: Date;
  onOpen: (placeId: string, name: string) => void;
}

const line = 'text-xs text-fg-secondary';

export function MemoryList({ data, accounts, kept, agentNames, now, onOpen }: MemoryListProps) {
  if (data.agents.length === 0) return <p className={line}>{MEMORY_LINES.noAgents}</p>;
  const headed = data.agents.length > 1;
  return (
    <div className="flex flex-col gap-6">
      {data.agents.map((agent) => (
        <AgentMemory
          key={agent.agent_type}
          agent={agent}
          heading={headed ? (agentNames?.get(agent.agent_type) ?? agent.agent_type) : null}
          accounts={accounts}
          kept={kept}
          now={now}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function AgentMemory({
  agent,
  heading,
  accounts,
  kept,
  now,
  onOpen,
}: {
  agent: ProjectMemoryAgent;
  heading: string | null;
  accounts: Accounts;
  kept: ReadonlySet<string>;
  now?: Date;
  onOpen: (placeId: string, name: string) => void;
}) {
  const refused = refusedLine(agent.refused);
  return (
    <section
      data-memory-agent={heading === null ? undefined : agent.agent_type}
      className="flex flex-col gap-5"
    >
      {heading !== null && (
        <h3 className="text-sm font-semibold text-fg">
          <bdi>{heading}</bdi>
        </h3>
      )}
      {agent.state === 'unavailable' ? (
        <p className={line}>
          {agent.reason === null
            ? MEMORY_LINES.listFailed
            : PROJECT_MEMORY_UNAVAILABLE_LINES[agent.reason]}
        </p>
      ) : (
        <>
          {agent.places.length === 0 && <p className={line}>{MEMORY_LINES.noPlaces}</p>}
          {agent.places.map((place) => (
            <MemoryPlace
              key={place.id}
              place={place}
              headingLevel={heading === null ? 'h3' : 'h4'}
              accounts={accounts}
              kept={kept}
              now={now}
              onOpen={onOpen}
            />
          ))}
          {refused !== null && <p className={line}>{refused}</p>}
        </>
      )}
    </section>
  );
}

function MemoryPlace({
  place,
  headingLevel: Heading,
  accounts,
  kept,
  now,
  onOpen,
}: {
  place: ProjectMemoryPlace;
  headingLevel: 'h3' | 'h4';
  accounts: Accounts;
  kept: ReadonlySet<string>;
  now?: Date;
  onOpen: (placeId: string, name: string) => void;
}) {
  const more = notShownMoreLine(place.not_shown_more);
  const empty = place.files.length === 0 && place.not_shown.length === 0;
  return (
    <section data-memory-folder={place.id} className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5 px-3">
        <Heading className="text-sm font-medium text-fg">
          <PlaceLabel place={place} accounts={accounts} />
        </Heading>
        <p dir="ltr" className="break-all font-mono text-2xs text-fg-muted">
          {place.path}
        </p>
      </div>
      <PlaceNotes place={place} />
      {empty ? (
        <p className={`px-3 ${line}`}>{MEMORY_LINES.emptyPlace}</p>
      ) : (
        place.files.length > 0 && (
          <ul className="flex flex-col">
            {place.files.map((file) => (
              <li key={file.name}>
                <FileRow
                  placeId={place.id}
                  file={file}
                  kept={kept.has(memoryRowKey(place.id, file.name))}
                  now={now}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        )
      )}
      {place.not_shown.length > 0 && (
        <div className="flex flex-col gap-0.5 px-3">
          <p className="text-2xs text-fg-muted">{MEMORY_LINES.notShown}</p>
          <ul className="flex flex-col gap-0.5">
            {place.not_shown.map((entry) => (
              <li
                key={`${entry.kind}\u0000${entry.name}`}
                className="break-all text-2xs text-fg-muted"
              >
                <bdi>{notShownLine(entry)}</bdi>
              </li>
            ))}
          </ul>
          {more !== null && <p className="text-2xs text-fg-muted">{more}</p>}
        </div>
      )}
      {place.not_shown.length === 0 && more !== null && (
        <p className="px-3 text-2xs text-fg-muted">{more}</p>
      )}
    </section>
  );
}

/** The place's label, an account's label isolated in a `<bdi>`. */
export function PlaceLabel({
  place,
  accounts,
}: {
  place: Pick<ProjectMemoryPlace, 'kind' | 'account_id'>;
  accounts: Accounts;
}) {
  if (place.kind === 'shared') return <>{MEMORY_LINES.places.shared}</>;
  if (place.kind === 'store') return <>{MEMORY_LINES.places.store}</>;
  const label = placeAccount(place, accounts);
  if (label === null) return <>{MEMORY_LINES.places.unknownAccount}</>;
  return (
    <>
      {MEMORY_LINES.places.account} <bdi>{label}</bdi>
    </>
  );
}

function PlaceNotes({ place }: { place: ProjectMemoryPlace }) {
  const notes: string[] = [];
  if (place.kind === 'shared')
    notes.push(place.named_by_puddle ? MEMORY_LINES.namedByPuddle : MEMORY_LINES.notNamed);
  if (place.busy) notes.push(MEMORY_LINES.placeBusy);
  if (place.cut) notes.push(MEMORY_LINES.placeCut);
  if (notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5 px-3">
      {notes.map((note) => (
        <p key={note} className={line}>
          {note}
        </p>
      ))}
    </div>
  );
}

function FileRow({
  placeId,
  file,
  kept,
  now,
  onOpen,
}: {
  placeId: string;
  file: ProjectMemoryFile;
  kept: boolean;
  now?: Date;
  onOpen: (placeId: string, name: string) => void;
}) {
  const meta = fileMeta(file, now);
  if (!opensAsMemoryText(file.name))
    return (
      // Wraps rather than cutting the name, since its reason needs room on a narrow window.
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
        <bdi className="min-w-0 break-all text-sm text-fg-muted">{file.name}</bdi>
        <span className="shrink-0 text-2xs text-fg-muted">{meta}</span>
        <span className="text-2xs text-fg-muted">{MEMORY_LINES.notMd}</span>
      </div>
    );
  return (
    <button
      type="button"
      data-memory-place={placeId}
      data-memory-name={file.name}
      aria-label={[file.name, meta, ...(kept ? [MEMORY_LINES.kept] : [])].join(', ')}
      onClick={() => onOpen(placeId, file.name)}
      className="flex w-full cursor-pointer items-center gap-3 rounded-[var(--ui-radius)] px-3 py-2 text-left transition-colors hover:bg-elevated focus-visible:bg-elevated"
    >
      <bdi className="min-w-0 truncate text-sm text-fg">{file.name}</bdi>
      <span className="shrink-0 text-2xs text-fg-muted">{meta}</span>
      {kept && <span className="shrink-0 text-2xs text-fg-secondary">{MEMORY_LINES.kept}</span>}
    </button>
  );
}
