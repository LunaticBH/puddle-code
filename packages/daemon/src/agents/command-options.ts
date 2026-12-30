/**
 * Option handling over a user's command flags (upstream's application 28.37),
 * shared by the adapters that take options out of them (upstream merge plan
 * 4.1). The adapters own the option names. Nothing here knows an agent.
 */

/** A two-character name `-x` used as `-xvalue` or `-x=value`, or `--name=value`. */
function attached(token: string, names: ReadonlySet<string>): string | null {
  const equals = token.indexOf('=');
  if (token.startsWith('--') && equals > 0 && names.has(token.slice(0, equals))) {
    return token.slice(0, equals);
  }
  if (/^-[A-Za-z]./.test(token) && names.has(token.slice(0, 2))) return token.slice(0, 2);
  return null;
}

/**
 * `args` without each option in `names` (each takes a value) for which
 * `drop(name, value)` holds. A separate value (`--name value`, `-x value`) goes
 * with its option, an attached one (`--name=value`, `-xvalue`, `-x=value`) is
 * part of it. Every other token, and everything after `--`, keeps its order.
 */
export function withoutValueOptions(
  args: readonly string[],
  names: ReadonlySet<string>,
  drop: (name: string, value: string | undefined) => boolean,
): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (token === '--') {
      kept.push(...args.slice(index));
      break;
    }
    if (names.has(token)) {
      const value = args[index + 1];
      if (drop(token, value)) {
        index++;
        continue;
      }
      kept.push(token);
      if (value !== undefined) kept.push(value);
      index++;
      continue;
    }
    const name = attached(token, names);
    if (name !== null) {
      const rest = token.slice(name.length);
      if (drop(name, rest.startsWith('=') ? rest.slice(1) : rest)) continue;
    }
    kept.push(token);
  }
  return kept;
}

/**
 * The first of `managed` that `args` uses, in upstream's matching (an exact
 * option, `option=value`, or an attached value after a two-character option),
 * as the refusal upstream gives its own list, or undefined.
 */
export function managedOptionIssue(
  args: readonly string[],
  managed: readonly string[],
): string | undefined {
  for (const arg of args) {
    const option = arg.split('=', 1)[0]!;
    const reserved = managed.find(
      (flag) => option === flag || (flag.length === 2 && arg.startsWith(flag)),
    );
    if (reserved) return `Puddle manages ${reserved} for this agent.`;
  }
  return undefined;
}
