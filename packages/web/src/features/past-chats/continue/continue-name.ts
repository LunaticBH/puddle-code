import { formatDate } from '../archive/archive-text';

/** The project name rule: at most 100 UTF-16 units (`createChatProjectRequestSchema`). */
const NAME_UNITS = 100;
/** `<name> 2` to `<name> 9`, the numbered names tried when the name is taken. */
const NUMBERS = [2, 3, 4, 5, 6, 7, 8, 9] as const;

/** Control characters, C0 and C1, which a project name may not hold. */
// eslint-disable-next-line no-control-regex -- the control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** Cuts to at most `units` UTF-16 units, never between the halves of a surrogate pair. */
function cutUnits(text: string, units: number): string {
  if (text.length <= units) return text;
  const last = text.charCodeAt(units - 1);
  // A high surrogate as the last kept unit would lose its pair.
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? units - 1 : units);
}

/**
 * The project name the continue dialog fills from the chat (contract C7):
 * control characters become spaces, the text is trimmed and cut to 100 units
 * without splitting a pair. An empty result names the chat by its created
 * date. A name in `taken` gives the first free of `<name> 2` to `<name> 9`,
 * with the base cut so the whole fits. When all are taken the base comes back
 * unchanged and the host decides (409 `project_exists`).
 */
export function fillContinueName(
  title: string,
  created: string | null,
  taken: ReadonlySet<string>,
): string {
  const cleaned = cutUnits(title.replace(CONTROL, ' ').trim(), NAME_UNITS);
  const name =
    cleaned !== '' ? cleaned : created ? `Untitled chat, ${formatDate(created)}` : 'Untitled chat';
  if (!taken.has(name)) return name;
  for (const n of NUMBERS) {
    const suffix = ` ${n}`;
    const candidate = `${cutUnits(name, NAME_UNITS - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return name;
}
