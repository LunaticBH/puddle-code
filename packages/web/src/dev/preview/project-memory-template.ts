import type {
  ProjectMemoryNotShown,
  ProjectMemoryPlaceKind,
  ProjectMemoryReadOnlyReason,
  ProjectMemoryUnavailableReason,
} from '@puddle/shared';

/**
 * The synthetic memory places of the UI preview (memory and history M18b),
 * one template per scenario of `sessionStorage['puddle-preview-memory']`.
 * Nothing here is read from a host: every name, path and text is invented.
 * `project-memory.ts` answers the routes from a model made of these.
 */

export interface PreviewMemoryFile {
  name: string;
  /** Null for a file that is not UTF-8. */
  text: string | null;
  /** Its hash is this number in hex, so it changes on every write. */
  version: number;
  mtime: number;
  /** The size on disk. A template gives it only when it is not the text's own. */
  size?: number;
  /** The bytes shown, for a cut file. */
  shown?: number;
  /** Why it cannot be changed, apart from a busy place. */
  reasons: ProjectMemoryReadOnlyReason[];
}

export interface PreviewMemoryPlace {
  id: string;
  kind: ProjectMemoryPlaceKind;
  account_id: number | null;
  path: string;
  named_by_puddle: boolean;
  busy: boolean;
  files: PreviewMemoryFile[];
  not_shown: ProjectMemoryNotShown[];
  not_shown_more: number;
  cut: boolean;
}

export interface PreviewMemoryAgent {
  agent_type: string;
  state: 'found' | 'unavailable';
  reason: ProjectMemoryUnavailableReason | null;
  places: PreviewMemoryPlace[];
  refused: number;
}

export interface PreviewMemoryModel {
  shared_config: boolean;
  agents: PreviewMemoryAgent[];
}

export const PREVIEW_MEMORY_PLACES = Object.freeze({
  shared: 'previewsharedplace0001',
  store: 'previewstoreplace00002',
  account: 'previewaccountplace003',
  fakeStore: 'previewfakestore000004',
});

const PROFILES = '/preview/profiles/0000000001';
const REASONS: readonly ProjectMemoryUnavailableReason[] = [
  'hashed',
  'bare',
  'no_main_worktree',
  'git_failed',
  'repository_missing',
];

/** Every scenario name. The empty name is the default template. */
export const PREVIEW_MEMORY_SCENARIOS: readonly string[] = Object.freeze([
  '',
  'empty',
  'empty-place',
  'no-agents',
  ...REASONS.map((reason) => `unavailable-${reason}`),
  'list-unavailable',
  'list-gateway',
  'list-offline',
  'list-missing',
  'list-refused',
  'list-broken',
  'cut',
  'shared-off',
  'two-agents',
  'old-host',
]);

const made = new Map<number, string>();

/** Short ASCII lines, exactly `bytes` long and ending in a line end, made once per length. */
function lines(bytes: number): string {
  const kept = made.get(bytes);
  if (kept !== undefined) return kept;
  const parts: string[] = [];
  let length = 0;
  for (let n = 1; length < bytes; n++) {
    const line = `- Note ${String(n).padStart(5, '0')}: a short line of sample memory text.\n`;
    parts.push(line);
    length += line.length;
  }
  const text = `${parts.join('').slice(0, bytes - 1)}\n`;
  made.set(bytes, text);
  return text;
}

/** Makes files with fresh versions and ages counted back from `now`. */
function maker(now: number, serial: () => number) {
  let minutes = 0;
  return (name: string, text: string | null, extra: Partial<PreviewMemoryFile> = {}) => ({
    name,
    text,
    version: serial(),
    mtime: now - (minutes += 7) * 60_000,
    reasons: [],
    ...extra,
  });
}

function place(
  id: string,
  kind: ProjectMemoryPlaceKind,
  path: string,
  extra: Partial<PreviewMemoryPlace> = {},
): PreviewMemoryPlace {
  return {
    id,
    kind,
    account_id: null,
    path,
    named_by_puddle: false,
    busy: false,
    files: [],
    not_shown: [],
    not_shown_more: 0,
    cut: false,
    ...extra,
  };
}

const found = (places: PreviewMemoryPlace[], refused = 0): PreviewMemoryAgent => ({
  agent_type: 'claude-code',
  state: 'found',
  reason: null,
  places,
  refused,
});

const sharedPath = `${PROFILES}/shared/claude-code/memory/-preview-repo`;

function defaultAgent(file: ReturnType<typeof maker>, named: boolean): PreviewMemoryAgent {
  const big = lines(262_144);
  return found(
    [
      place(PREVIEW_MEMORY_PLACES.shared, 'shared', sharedPath, {
        named_by_puddle: named,
        files: [
          file('MEMORY.md', '# Memory\n\n- The reading list favours short novels.\n'),
          file('travel notes.md', '# Travel notes\n\n- Pack light for short trips.\n'),
          file('50% off + more #1.md', '# Offers\n\n- Half price on Tuesdays.\n'),
          file('long.md', lines(200 * 1024)),
          file('big.md', big, { size: 307_200, shown: 262_144, reasons: ['cut'] }),
          file('notes.txt', 'Plain notes kept beside the memory files.\n', {
            reasons: ['not_md'],
          }),
        ],
        not_shown: [
          { name: 'linked.md', kind: 'link' },
          { name: 'old', kind: 'folder' },
        ],
        not_shown_more: 2,
      }),
      place(
        PREVIEW_MEMORY_PLACES.store,
        'store',
        `${PROFILES}/sessions/claude-code/-preview-repo/memory`,
        { busy: true, files: [file('MEMORY.md', '# Memory\n\n- Keep replies short.\n')] },
      ),
      place(
        PREVIEW_MEMORY_PLACES.account,
        'account',
        `${PROFILES}/accounts/claude-code/work/projects/-preview-repo/memory`,
        {
          account_id: 1,
          files: [
            file('crlf.md', '# Notes\r\n\r\n- Written with Windows line ends.\r\n', {
              reasons: ['cr'],
            }),
            file('bom.md', '﻿# Notes\n\n- Starts with a byte order mark.\n', {
              reasons: ['bom'],
            }),
            file('latin1.md', null, { size: 26, reasons: ['not_utf8'] }),
            file('<img src=x onerror=alert(1)>.md', '# A hostile name\n\n- Shown as text.\n'),
          ],
        },
      ),
    ],
    1,
  );
}

/**
 * The model a scenario starts from, or null for a scenario whose list
 * answers an error instead.
 */
export function previewMemoryTemplate(
  scenario: string,
  now: number,
  serial: () => number,
): PreviewMemoryModel | null {
  const file = maker(now, serial);
  if (scenario.startsWith('list-')) return null;
  if (scenario.startsWith('unavailable-')) {
    const reason = scenario.slice('unavailable-'.length) as ProjectMemoryUnavailableReason;
    return {
      shared_config: true,
      agents: [{ agent_type: 'claude-code', state: 'unavailable', reason, places: [], refused: 0 }],
    };
  }
  switch (scenario) {
    case 'empty':
      return { shared_config: true, agents: [found([])] };
    case 'empty-place':
      return {
        shared_config: true,
        agents: [
          found([
            place(PREVIEW_MEMORY_PLACES.shared, 'shared', sharedPath, { named_by_puddle: true }),
          ]),
        ],
      };
    case 'no-agents':
      return { shared_config: true, agents: [] };
    case 'cut':
      return {
        shared_config: true,
        agents: [
          found([
            place(PREVIEW_MEMORY_PLACES.shared, 'shared', sharedPath, {
              named_by_puddle: true,
              cut: true,
              files: Array.from({ length: 256 }, (_, i) => {
                const n = String(i + 1).padStart(3, '0');
                return file(`topic-${n}.md`, `# Topic ${n}\n\n- A sample topic.\n`);
              }),
              not_shown: Array.from({ length: 64 }, (_, i) => ({
                name: `linked-${String(i + 1).padStart(2, '0')}.md`,
                kind: 'link' as const,
              })),
              not_shown_more: 7,
            }),
          ]),
        ],
      };
    case 'shared-off':
      return { shared_config: false, agents: [defaultAgent(file, false)] };
    case 'two-agents':
      return {
        shared_config: true,
        agents: [
          defaultAgent(file, true),
          {
            agent_type: 'fake-agent',
            state: 'found',
            reason: null,
            refused: 0,
            places: [
              place(
                PREVIEW_MEMORY_PLACES.fakeStore,
                'store',
                `${PROFILES}/sessions/fake-agent/-preview-repo/memory`,
                { files: [file('MEMORY.md', '# Memory\n\n- A second agent keeps this.\n')] },
              ),
            ],
          },
        ],
      };
    default:
      return { shared_config: true, agents: [defaultAgent(file, true)] };
  }
}
