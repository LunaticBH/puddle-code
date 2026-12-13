import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Whether Gemini CLI 0.73.0 trusts `worktreePath`, by its own rule, read in
 * the bundle (K22 review). In a folder it does not trust, it loads no hooks
 * from settings (HookRegistry.processHooksFromConfig), Puddle's included, and
 * a headless run exits (folderTrustCheck). Puddle never trusts a folder on the
 * user's behalf: this only reads what Gemini would decide.
 *
 * checkPathTrust: `GEMINI_RESTRICTED_MODE=true` or
 * `GEMINI_CLI_TRUST_WORKSPACE=false` distrusts and `GEMINI_CLI_TRUST_WORKSPACE=true`
 * trusts. Folder trust switched off in settings trusts everything. Then the
 * account's `trustedFolders.json`: the longest matching rule wins, `TRUST_PARENT`
 * covering its rule's parent, and no rule means Gemini asks, which counts as
 * not trusted at launch. A file Gemini cannot load stops it (FatalConfigError).
 * An IDE companion's trust is not seen here: a Puddle terminal has none.
 *
 * Errs towards false: an unreadable or oversized file never reads as trust.
 * `env` is the agent's environment and `configDir` its `GEMINI_CLI_HOME`.
 */
export function geminiWorkspaceTrusted(
  worktreePath: string,
  configDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const value = (key: string) => envValue(env, key, platform);
  if (value('GEMINI_RESTRICTED_MODE') === 'true' || value('GEMINI_CLI_TRUST_WORKSPACE') === 'false')
    return false;
  if (value('GEMINI_CLI_TRUST_WORKSPACE') === 'true') return true;
  if (!folderTrustEnabled(configDir, value, platform)) return true;
  const file = value('GEMINI_CLI_TRUSTED_FOLDERS_PATH') || trustedFoldersPath(configDir, value);
  const rules = loadRules(file, platform);
  return rules !== null && pathTrusted(rules, worktreePath, platform) === true;
}

const LEVELS = ['TRUST_FOLDER', 'TRUST_PARENT', 'DO_NOT_TRUST'] as const;
type Level = (typeof LEVELS)[number];
/** Larger files are not read: none of these needs more. */
const MAX_BYTES = 1024 * 1024;

function envValue(env: NodeJS.ProcessEnv, key: string, platform: NodeJS.Platform) {
  if (platform !== 'win32') return env[key];
  const name = Object.keys(env).find((candidate) => candidate.toUpperCase() === key);
  return name === undefined ? undefined : env[name];
}

/** Storage.getGlobalRuntimeDir: the account's `.gemini`, or `.cache/.gemini` under sandbox-exec. */
function trustedFoldersPath(configDir: string, value: (key: string) => string | undefined) {
  const runtime =
    value('SANDBOX') === 'sandbox-exec'
      ? path.join(configDir, '.cache', '.gemini')
      : path.join(configDir, '.gemini');
  return path.join(runtime, 'trustedFolders.json');
}

/** Storage.getSystemSettingsPath, for the platform Gemini runs on. */
function systemSettingsPath(value: (key: string) => string | undefined, platform: string) {
  const override = value('GEMINI_CLI_SYSTEM_SETTINGS_PATH');
  if (override) return override;
  if (platform === 'darwin') return '/Library/Application Support/GeminiCli/settings.json';
  if (platform === 'win32') return 'C:\\ProgramData\\gemini-cli\\settings.json';
  return '/etc/gemini-cli/settings.json';
}

/**
 * `security.folderTrust.enabled ?? true` over the settings loadSettings merges
 * for its trust check: system defaults, then the account's user settings, then
 * system settings, each later file winning. An unreadable file adds nothing.
 * Only `false` reads as off here: Gemini would also take another falsy value,
 * or a variable that expands to nothing, as off, and erring keeps it on.
 */
function folderTrustEnabled(
  configDir: string,
  value: (key: string) => string | undefined,
  platform: NodeJS.Platform,
): boolean {
  const system = systemSettingsPath(value, platform);
  const pathModule = platform === 'win32' ? path.win32 : path.posix;
  const defaults =
    value('GEMINI_CLI_SYSTEM_DEFAULTS_PATH') ||
    pathModule.join(pathModule.dirname(system), 'system-defaults.json');
  let merged: unknown = undefined;
  for (const file of [defaults, path.join(configDir, '.gemini', 'settings.json'), system]) {
    const setting = readJson(file)?.['security'];
    const trust = isRecord(setting) ? setting['folderTrust'] : undefined;
    const enabled = isRecord(trust) ? trust['enabled'] : undefined;
    if (enabled !== undefined) merged = enabled;
  }
  return merged !== false;
}

/** loadTrustedFolders: rules keyed by normalised path, or null when Gemini would stop. */
function loadRules(file: string, platform: NodeJS.Platform): Map<string, Level> | null {
  if (!existsSync(file)) return new Map();
  const parsed = readJson(file);
  if (parsed === null) return null;
  const rules = new Map<string, Level>();
  for (const [raw, level] of Object.entries(parsed)) {
    if (!LEVELS.includes(level as Level)) return null;
    rules.set(normalisePath(raw, platform), level as Level);
  }
  return rules;
}

/** LoadedTrustedFolders.isPathTrusted. */
function pathTrusted(
  rules: Map<string, Level>,
  location: string,
  platform: NodeJS.Platform,
): boolean | undefined {
  const pathModule = platform === 'win32' ? path.win32 : path.posix;
  const target = normalisePath(realPath(location), platform);
  let longest = -1;
  let found: Level | undefined;
  for (const [rule, level] of rules) {
    const effective = level === 'TRUST_PARENT' ? pathModule.dirname(rule) : rule;
    if (!isSubpath(normalisePath(realPath(effective), platform), target, platform)) continue;
    if (rule.length > longest) {
      longest = rule.length;
      found = level;
    }
  }
  if (found === 'DO_NOT_TRUST') return false;
  return found === undefined ? undefined : true;
}

function realPath(location: string): string {
  try {
    return existsSync(location) ? realpathSync(location) : location;
  } catch {
    return location;
  }
}

/** normalizePath: absolute, forward slashes, lower case where the file system ignores case. */
export function normalisePath(location: string, platform: NodeJS.Platform): string {
  const pathModule = platform === 'win32' ? path.win32 : path.posix;
  const absolute = pathModule.resolve(location).replace(/\\/g, '/');
  return platform === 'win32' || platform === 'darwin' ? absolute.toLowerCase() : absolute;
}

function isSubpath(parent: string, child: string, platform: NodeJS.Platform): boolean {
  const pathModule = platform === 'win32' ? path.win32 : path.posix;
  let p = pathModule.resolve(parent);
  let c = pathModule.resolve(child);
  if (platform === 'win32' && (p.includes('~') || c.includes('~'))) {
    p = realPath(p);
    c = realPath(c);
  }
  if (platform === 'darwin') {
    p = p.toLowerCase();
    c = c.toLowerCase();
  }
  const relative = pathModule.relative(p, c);
  return (
    !relative.startsWith(`..${pathModule.sep}`) &&
    relative !== '..' &&
    !pathModule.isAbsolute(relative)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A JSON object with comments, as Gemini reads its files, or null. */
function readJson(file: string): Record<string, unknown> | null {
  try {
    if (statSync(file).size > MAX_BYTES) return null;
    const parsed: unknown = JSON.parse(stripComments(readFileSync(file, 'utf8')));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** strip-json-comments with its defaults: `//` and block comments outside strings become spaces. */
export function stripComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += char;
      if (char === '\\' && next !== undefined) {
        out += next;
        i++;
      } else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += text[i] === '\r' ? '\r' : ' ';
        i++;
      }
      i--;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\r\n]/g, ' ');
      i = stop - 1;
    } else out += char;
  }
  return out;
}
