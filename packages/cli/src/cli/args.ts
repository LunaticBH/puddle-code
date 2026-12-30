import { CliError } from '../lib/types.js';
import { hostUpdateOperationSchema } from '@puddle/shared';
import { parseRemoteArgs, type RemoteCommand } from './remote.js';
import { looksLikeSource, sourceCommand, type SourceCommand } from './management/source-args.js';

export type Command =
  | RemoteCommand
  | SourceCommand
  | {
      cmd: 'launch';
      /** 'local' or user@host — the parser normalises "no argument" to 'local'. */
      target: string;
      port?: number;
      /**
       * Start the UI-port probe here without insisting on it (unlike --port,
       * which is strict). `refresh` uses this to land the new frontend back on
       * the old origin so an open browser tab survives the swap.
       */
      preferPort?: number;
      /** Daemon port on the remote host; meaningless (and rejected) locally. */
      remotePort?: number;
      noBrowser: boolean;
      noUpgrade: boolean;
      tarball?: string;
      foreground: boolean;
    }
  | {
      cmd: 'refresh';
      /** 'local' or user@host; omitted → the sole running frontend. */
      target?: string;
      port?: number;
      remotePort?: number;
      noBrowser: boolean;
      noUpgrade: boolean;
      tarball?: string;
      foreground: boolean;
    }
  | { cmd: 'list' }
  | { cmd: 'kill'; target?: string; all: boolean }
  | { cmd: 'status'; host?: string }
  | {
      cmd: 'updates';
      host?: string;
      operation?: string;
      cancel: boolean;
      recover: boolean;
      continue?: boolean;
    }
  | { cmd: 'attach'; host?: string; session: string; term?: string }
  | { cmd: 'logs'; host?: string; session?: string; term?: string; follow: boolean }
  | {
      cmd: 'install';
      what: 'daemon' | 'runtime' | 'desktop';
      /** Release to install (bare X.Y.Z); absent = newest. */
      version?: string;
      host?: string;
      tarball?: string;
    }
  | {
      cmd: 'upgrade';
      /** Absent = every component installed on the target (cli upgraded last). */
      what?: 'cli' | 'daemon' | 'runtime' | 'desktop';
      version?: string;
      host?: string;
      tarball?: string;
    }
  | {
      cmd: 'remove';
      what: 'cli' | 'daemon' | 'desktop';
      host?: string;
      yes: boolean;
      purge: boolean;
      stopRuntimes?: boolean;
    }
  | { cmd: 'help' }
  | { cmd: 'version' };

const COMPONENTS = ['cli', 'daemon', 'runtime', 'desktop'] as const;
export type Component = (typeof COMPONENTS)[number];

/**
 * `daemon`, `daemon@v0.0.32`, or a bare `@v0.0.31` (a version for every
 * component — upgrade only). The `v` is optional; the stored version never
 * carries it. Returns null when the positional is not component-shaped at all
 * (e.g. a `user@host` target).
 */
export function parseComponentSpec(raw: string): { what?: Component; version?: string } | null {
  const at = raw.indexOf('@');
  const name = at === -1 ? raw : raw.slice(0, at);
  const versionRaw = at === -1 ? undefined : raw.slice(at + 1);
  if (name !== '' && !(COMPONENTS as readonly string[]).includes(name)) return null;
  if (name === '' && versionRaw === undefined) return null;
  let version: string | undefined;
  if (versionRaw !== undefined) {
    version = versionRaw.replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      throw new CliError(
        'bad_arguments',
        `'${versionRaw}' is not a release version`,
        'versions look like @v0.0.32 (or @0.0.32)',
      );
    }
  }
  return {
    ...(name !== '' ? { what: name as Component } : {}),
    ...(version !== undefined ? { version } : {}),
  };
}

export const USAGE = `Puddle — self-hosted orchestrator for CLI coding agents

usage:
  puddle launch  [local | user@host] [--port <p>] [--remote-port <p>]
                 [--foreground] [--no-browser] [--no-upgrade] [--tarball <path>]
  puddle refresh [local | user@host] [--port <p>] [--remote-port <p>]
                 [--foreground] [--no-browser] [--no-upgrade] [--tarball <path>]
  puddle list
  puddle kill    [local | user@host | --all]
  puddle status  [user@host]
  puddle updates [user@host] [--operation <id>] [--cancel | --recover | --continue]
  puddle attach  [user@host] <session> [--term <id>]
  puddle logs    [user@host] [session] [--term <id>] [-f|--follow]
  puddle install                          # build and install all components from .
  puddle build                            # build all components from .
  puddle install <daemon|runtime|desktop>[@version] [user@host] [--tarball <path>]
  puddle install <cli|daemon|runtime|desktop> <path|git-url> [user@host] [--ref <ref>]
  puddle install <cli|daemon|runtime|desktop>[@version] <package-file|archive-url> [user@host]
  puddle build   <cli|daemon|runtime|desktop> [path|git-url] [--ref <ref>] [--out-dir <path>]
  puddle upgrade [cli|daemon|runtime|desktop][@version] [user@host] [--tarball <path>]
  puddle remove  <cli|daemon|desktop> [user@host] [--yes] [--purge] [--stop-runtimes]
  puddle remote enable --profile <profile-id> [user@host] --service <https-origin> --app-origin <https-origin>
                       [--foreground]
  puddle remote status|pair|devices|disable|reset --profile <profile-id> [user@host]
  puddle remote run [user@host]
  puddle remote approve|revoke <device-id> --profile <profile-id> [user@host]
  puddle --version | --help

--version lists the installed CLI, daemon, runtime default and desktop app with the protocol
each speaks (daemon cN reports the connector’s remote protocol); absent local components are reported as not installed.

launch serves the frontend at http://localhost:7433 against the daemon on this
machine when no host (or 'local') is given — installing it under ~/.puddle if
needed — and does the same for an SSH host through one tunnel. It keeps
running in the background once ready, so the terminal may close (--foreground
to stay attached; Ctrl-C then stops the frontend). refresh stops a target's
frontend (even a wedged one) and runs the full launch flow again — tunnel,
daemon restart if needed — keeping the old UI port so open tabs survive.
An older host protocol prompts before updating its daemon; --no-upgrade
aborts before prompting. Without a terminal, upgrade the daemon explicitly first.
An installed independent-runtime host starts its selected service without
reinstalling. Interrupted activation requires explicit update recovery.
list shows running frontends; kill stops one. Sessions keep running under a
persistent supervisor; an SSH-attached daemon keeps their state for the next launch.

install puts a component in place: 'daemon' under ~/.puddle on this machine
or a user@host, 'desktop' as the macOS app bundle — or, on Linux, an
AppImage placed where you say (default ~/puddle), then opened in the file
manager. Already installed and no @version → nothing changes.
With a source path or Git URL, install builds and replaces even the same version.
Packaged files skip building, with a caller-supplied-package warning. Versions are
read passively; a renamed AppImage needs desktop@version. CLI archives must match
the existing npm/standalone channel. A supplied .sha256 is verified; without one,
the recorded checksum protects delivery only and does not establish publisher trust.
build only creates archives (source defaults to the current directory).
Without a component, build/install use all four components from the current checkout.
Use --source <path|git-url> to select another checkout, or an explicit component to limit work.
All packaging finishes before installation starts; installation stops on the first failure.
Completed installations are retained, with the CLI replaced last.
cli includes the browser UI; desktop is the Electron app.
Use --source <path> for an ambiguous relative path; --ref builds a committed Git
revision in a temporary checkout. Without --ref, local edits are included.
Builds need Git, pnpm and native build tools; they run the source's build scripts.
Host archives target the build machine's OS/architecture. Existing frontends keep
their assets until you run puddle refresh; existing runtimes keep their pinned build.
runtime changes the default puddler build for future launches; running runtimes
keep their pinned build. It requires a running host at application protocol 25.7+
and an available user service manager. A local runtime --tarball needs @version.
updates observes the current host update, or the exact --operation id; --cancel
requires that id and only cancels an operation before dispatch.
--recover also requires the exact id and application protocol 25.11+; it verifies
a completed installation after a lost reply, without repeating installation or
service commands. An incomplete installation stays pending for recovery.
--continue requires the exact id and a staged daemon supporting application 25.12+.
It records one independent continuation of an interrupted daemon update, including
when the daemon cannot connect. Inspect the recorded attempt; acceptance is not completion.
upgrade moves components to the newest release (or the named @version),
installing any that are missing; with no component it covers everything
installed on the target — the CLI last, using its installation channel.
Daemon upgrades use the host coordinator when supported, preserving independent
runtimes and asking before interrupting daemon-owned work. Legacy transitions
report their session interruptions. An unavailable modern coordinator is not bypassed.
cli and desktop are
client-machine artefacts: user@host targets daemon and runtime components. remove
uninstalls a component after confirmation. On persistent hosts, daemon removal
disables remote access and stops daemon-owned work, then retains independent
runtimes by default, including huddle triggers and scripts. --stop-runtimes
explicitly stops all work in the reviewed runtimes, including agents, shell jobs
and huddles. Data and pinned releases remain for 'puddle install daemon'.
Coordinated --purge requires a compatible daemon (feature introduced in application
25.20) and separate runtime-stop consent (--yes --purge --stop-runtimes for
non-interactive use). After removal,
reboot the target and rerun the explicit purge command to delete reviewed managed
data. Installation locks, private recovery records and retained releases remain.
Unsupported persistent hosts refuse purge before mutation; upgrade first or use a
compatible removal client to retain data.
Legacy removal keeps data unless you separately confirm --purge.`;

/** Hand-rolled argv parser — the surface is small enough to own outright. */
export function parseArgs(argv: string[]): Command {
  const [cmd, ...rest] = argv;
  if (cmd === 'remote') return parseRemoteArgs(rest);
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h')
    return { cmd: 'help' };
  if (cmd === '--version' || cmd === '-v') return { cmd: 'version' };

  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === undefined) continue;
    if (arg.startsWith('-')) {
      const valued = new Set([
        '--port',
        '--prefer-port',
        '--remote-port',
        '--tarball',
        '--term',
        '--operation',
        '--ref',
        '--out-dir',
        '--source',
      ]);
      if (valued.has(arg)) {
        const value = rest[i + 1];
        if (value === undefined || value.startsWith('-')) {
          throw new CliError('bad_arguments', `${arg} needs a value`);
        }
        flags.set(arg, value);
        i += 1;
      } else {
        flags.set(arg, true);
      }
    } else {
      positionals.push(arg);
    }
  }

  const intFlag = (name: string): number | undefined => {
    const raw = flags.get(name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new CliError('bad_arguments', `${name} must be an integer between 1 and 65535`);
    }
    return value;
  };
  const strFlag = (name: string): string | undefined => {
    const raw = flags.get(name);
    return typeof raw === 'string' ? raw : undefined;
  };
  const used = new Set<string>();
  const expect = (...names: string[]) => {
    names.forEach((n) => used.add(n));
    for (const key of flags.keys()) {
      if (!used.has(key)) throw new CliError('bad_arguments', `unknown flag ${key} for '${cmd}'`);
    }
  };

  switch (cmd) {
    case 'launch': {
      if (positionals.length > 1)
        throw new CliError('bad_arguments', 'launch takes at most one target');
      const target = positionals[0] ?? 'local';
      const port = intFlag('--port');
      const preferPort = intFlag('--prefer-port');
      const remotePort = intFlag('--remote-port');
      const tarball = strFlag('--tarball');
      expect(
        '--port',
        '--prefer-port',
        '--remote-port',
        '--no-browser',
        '--no-upgrade',
        '--tarball',
        '--foreground',
      );
      if (target === 'local' && remotePort !== undefined) {
        throw new CliError('bad_arguments', '--remote-port only applies to an SSH target');
      }
      return {
        cmd: 'launch',
        target,
        ...(port !== undefined ? { port } : {}),
        ...(preferPort !== undefined ? { preferPort } : {}),
        ...(remotePort !== undefined ? { remotePort } : {}),
        ...(tarball !== undefined ? { tarball } : {}),
        noBrowser: flags.has('--no-browser'),
        noUpgrade: flags.has('--no-upgrade'),
        foreground: flags.has('--foreground'),
      };
    }
    // The pre-unification verbs, kept only to say what replaced them.
    case 'start':
      throw new CliError('bad_arguments', `'start' is now: puddle launch`);
    case 'connect':
      throw new CliError(
        'bad_arguments',
        `'connect' is now: puddle launch ${positionals[0] ?? 'user@host'}`,
      );
    case 'refresh': {
      if (positionals.length > 1)
        throw new CliError('bad_arguments', 'refresh takes at most one target');
      const target = positionals[0];
      const port = intFlag('--port');
      const remotePort = intFlag('--remote-port');
      const tarball = strFlag('--tarball');
      expect(
        '--port',
        '--remote-port',
        '--no-browser',
        '--no-upgrade',
        '--tarball',
        '--foreground',
      );
      return {
        cmd: 'refresh',
        ...(target !== undefined ? { target } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(remotePort !== undefined ? { remotePort } : {}),
        ...(tarball !== undefined ? { tarball } : {}),
        noBrowser: flags.has('--no-browser'),
        noUpgrade: flags.has('--no-upgrade'),
        foreground: flags.has('--foreground'),
      };
    }
    case 'list': {
      if (positionals.length > 0)
        throw new CliError('bad_arguments', 'list takes no positional arguments');
      expect();
      return { cmd: 'list' };
    }
    case 'kill': {
      if (positionals.length > 1)
        throw new CliError('bad_arguments', 'kill takes at most one target');
      expect('--all');
      const all = flags.has('--all');
      const target = positionals[0];
      if (all && target !== undefined)
        throw new CliError('bad_arguments', 'kill takes a target or --all, not both');
      return { cmd: 'kill', all, ...(target !== undefined ? { target } : {}) };
    }
    case 'status': {
      if (positionals.length > 1)
        throw new CliError('bad_arguments', 'status takes at most a host');
      expect();
      const host = positionals[0];
      return { cmd: 'status', ...(host !== undefined ? { host } : {}) };
    }
    case 'updates': {
      if (positionals.length > 1)
        throw new CliError('bad_arguments', 'updates takes at most a host');
      expect('--operation', '--cancel', '--recover', '--continue');
      const operation = strFlag('--operation');
      const cancel = flags.has('--cancel');
      const recover = flags.has('--recover');
      const continuing = flags.has('--continue');
      if (
        operation !== undefined &&
        !hostUpdateOperationSchema.shape.id.safeParse(operation).success
      )
        throw new CliError('bad_arguments', '--operation requires the complete update id');
      if (cancel && operation === undefined)
        throw new CliError('bad_arguments', '--cancel requires an exact --operation id');
      if (recover && operation === undefined)
        throw new CliError('bad_arguments', '--recover requires an exact --operation id');
      if (continuing && operation === undefined)
        throw new CliError('bad_arguments', '--continue requires an exact --operation id');
      if ([recover, cancel, continuing].filter(Boolean).length > 1)
        throw new CliError('bad_arguments', 'Choose one of --cancel, --recover or --continue');
      return {
        cmd,
        host: positionals[0],
        operation,
        cancel,
        recover,
        ...(continuing ? { continue: true } : {}),
      };
    }
    case 'attach': {
      // Two positionals → host + session; one → session on the local daemon.
      const [first, second, extra] = positionals;
      if (first === undefined) {
        throw new CliError(
          'bad_arguments',
          'attach needs a session: puddle attach [user@host] <session>',
        );
      }
      if (extra !== undefined)
        throw new CliError('bad_arguments', 'attach takes at most host + session');
      const term = strFlag('--term');
      expect('--term');
      return second === undefined
        ? { cmd: 'attach', session: first, ...(term !== undefined ? { term } : {}) }
        : { cmd: 'attach', host: first, session: second, ...(term !== undefined ? { term } : {}) };
    }
    case 'logs': {
      const [first, second, extra] = positionals;
      if (extra !== undefined)
        throw new CliError('bad_arguments', 'logs takes at most host + session');
      const term = strFlag('--term');
      expect('--term', '-f', '--follow');
      const follow = flags.has('-f') || flags.has('--follow');
      // Disambiguate one positional: user@host is a host, anything else a session.
      if (second !== undefined) {
        return {
          cmd: 'logs',
          host: first as string,
          session: second,
          follow,
          ...(term !== undefined ? { term } : {}),
        };
      }
      if (first === undefined)
        return { cmd: 'logs', follow, ...(term !== undefined ? { term } : {}) };
      return first.includes('@')
        ? { cmd: 'logs', host: first, follow, ...(term !== undefined ? { term } : {}) }
        : { cmd: 'logs', session: first, follow, ...(term !== undefined ? { term } : {}) };
    }
    case 'build': {
      expect('--ref', '--out-dir', '--source');
      if (positionals.length > 2 || (strFlag('--source') && positionals[1]))
        throw new CliError('bad_arguments', 'build takes a component and one source');
      return sourceCommand('build', positionals[0], strFlag('--source') ?? positionals[1], {
        ...(strFlag('--ref') ? { ref: strFlag('--ref') } : {}),
        ...(strFlag('--out-dir') ? { outDir: strFlag('--out-dir') } : {}),
      });
    }
    case 'install': {
      const source = strFlag('--source');
      if (
        positionals.length === 0 ||
        positionals[0] === 'all' ||
        source !== undefined ||
        (positionals[1] !== undefined &&
          (looksLikeSource(positionals[1]) || positionals[0] === 'cli'))
      ) {
        expect('--source', '--ref', '--out-dir');
        if (positionals.length > (source === undefined ? 3 : 2))
          throw new CliError(
            'bad_arguments',
            'source install takes a component, source and optional host',
          );
        const host = positionals[source === undefined ? 2 : 1];
        return sourceCommand('install', positionals[0], source ?? positionals[1], {
          ...(host && host !== 'local' ? { host } : {}),
          ...(strFlag('--ref') ? { ref: strFlag('--ref') } : {}),
          ...(strFlag('--out-dir') ? { outDir: strFlag('--out-dir') } : {}),
        });
      }
      const [specRaw, host, extra] = positionals;
      if (extra !== undefined)
        throw new CliError('bad_arguments', 'install takes at most a component + host');
      const tarball = strFlag('--tarball');
      expect('--tarball');
      const spec = specRaw !== undefined ? parseComponentSpec(specRaw) : null;
      if (spec?.what === undefined || spec.what === 'cli') {
        throw new CliError(
          'bad_arguments',
          'install takes one of: daemon | runtime | desktop (with an optional @version)',
          spec?.what === 'cli'
            ? 'install the CLI with the public install.sh or npm; update it with puddle upgrade cli'
            : 'e.g. puddle install daemon@v0.0.32 user@host',
        );
      }
      return {
        cmd: 'install',
        what: spec.what,
        ...(spec.version !== undefined ? { version: spec.version } : {}),
        ...(host !== undefined ? { host } : {}),
        ...(tarball !== undefined ? { tarball } : {}),
      };
    }
    case 'upgrade': {
      const tarball = strFlag('--tarball');
      expect('--tarball');
      if (positionals.length > 2)
        throw new CliError('bad_arguments', 'upgrade takes at most a component + host');
      // The first positional may be a component spec (`daemon`, `desktop@v…`),
      // a bare `@version` (that version for everything installed), or already
      // the host; version specs start with `@`, hosts have text before theirs.
      const [first, second] = positionals;
      const spec = first !== undefined ? parseComponentSpec(first) : null;
      const host = spec === null ? first : second;
      if (spec === null && second !== undefined)
        throw new CliError(
          'bad_arguments',
          `'${first}' is not a component`,
          'upgrade takes [cli|daemon|runtime|desktop][@version], then an optional user@host',
        );
      return {
        cmd: 'upgrade',
        ...(spec?.what !== undefined ? { what: spec.what } : {}),
        ...(spec?.version !== undefined ? { version: spec.version } : {}),
        ...(host !== undefined ? { host } : {}),
        ...(tarball !== undefined ? { tarball } : {}),
      };
    }
    case 'remove': {
      const [what, host, extra] = positionals;
      if (extra !== undefined)
        throw new CliError('bad_arguments', 'remove takes at most a component + host');
      expect('--yes', '--purge', '--stop-runtimes');
      if (what === undefined || !['cli', 'daemon', 'desktop'].includes(what)) {
        throw new CliError(
          'bad_arguments',
          'remove needs a component: cli | daemon | desktop',
          what !== undefined && /^(cli|daemon|desktop)@/.test(what)
            ? 'remove takes no @version — a removal has no version to pick'
            : 'e.g. puddle remove daemon user@host',
        );
      }
      const purge = flags.has('--purge');
      if (flags.has('--stop-runtimes') && what !== 'daemon')
        throw new CliError('bad_arguments', '--stop-runtimes only applies to daemon removal');
      if (purge && what !== 'daemon') {
        throw new CliError(
          'bad_arguments',
          '--purge only applies to the daemon (it deletes ~/.puddle)',
        );
      }
      return {
        cmd: 'remove',
        what: what as Extract<Command, { cmd: 'remove' }>['what'],
        ...(host !== undefined ? { host } : {}),
        yes: flags.has('--yes'),
        purge,
        ...(flags.has('--stop-runtimes') ? { stopRuntimes: true } : {}),
      };
    }
    default:
      throw new CliError('bad_arguments', `unknown command '${cmd}'`, 'see: puddle --help');
  }
}

/**
 * The argv that parses back to this launch command — what a detached re-exec
 * runs when the launching command was NOT launch itself (`refresh` kills the
 * old frontend, then detaches the rebuilt command). Kept next to `parseArgs`
 * so the two stay inverse of each other.
 */
export function argvFor(command: Extract<Command, { cmd: 'launch' }>): string[] {
  const argv: string[] = ['launch'];
  if (command.target !== 'local') argv.push(command.target);
  if (command.port !== undefined) argv.push('--port', String(command.port));
  if (command.preferPort !== undefined) argv.push('--prefer-port', String(command.preferPort));
  if (command.remotePort !== undefined) argv.push('--remote-port', String(command.remotePort));
  if (command.tarball !== undefined) argv.push('--tarball', command.tarball);
  if (command.noBrowser) argv.push('--no-browser');
  if (command.noUpgrade) argv.push('--no-upgrade');
  if (command.foreground) argv.push('--foreground');
  return argv;
}
