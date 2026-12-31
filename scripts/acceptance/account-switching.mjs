#!/usr/bin/env node
// Helpers for the manual two-account run in docs/acceptance/host/account-switching.md.
//
//   node scripts/acceptance/account-switching.mjs check
//       Refuses to bless a terminal that could touch the owner's real daemon,
//       real home or a coding agent's environment. Run it right before launch.
//   node scripts/acceptance/account-switching.mjs install-recorder <account folder> <out.jsonl>
//       Adds hook groups that record StopFailure and Notification payloads to
//       one Puddle account's settings.json (facts 1 to 3).
//   node scripts/acceptance/account-switching.mjs recorder-hooks <out.jsonl>
//       Prints those hook groups instead of writing them.
//   node scripts/acceptance/account-switching.mjs record <out.jsonl>
//       The recorder those hooks call. Reads one payload on stdin.
//
// Nothing here starts claude or puddled, reads a credential file or prints the
// value of an environment variable.
import { spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import {
  accessSync,
  appendFileSync,
  constants,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The CLI serves the UI on 7433 and the daemon listens on 7434. */
export const ACCEPTANCE_PORTS = [7433, 7434];

/** Variables a coding agent or a Puddle terminal sets. The daemon would hand them to every agent. */
const AGENT_SHELL =
  /^(CLAUDECODE|CLAUDE_CODE_.+|PUDDLE_AGENT_.+|PUDDLE_CAPTURE_ENV|PUDDLE_HISTFILE)$/;
const API_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/** Hook payload fields kept as text. Every other field is recorded by name only. */
const RECORDED_FIELDS = [
  'hook_event_name',
  'error',
  'error_details',
  'notification_type',
  'message',
];
const RECORDED_TEXT_LIMIT = 500;
const RECORDED_INPUT_LIMIT = 1024 * 1024;

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function pathApi(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function normalised(value, platform) {
  const api = pathApi(platform);
  const plain = platform === 'win32' ? value.replace(/^\\\\\?\\/, '') : value;
  const resolved = api.resolve(plain);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a, b, platform) {
  return normalised(a, platform) === normalised(b, platform);
}

function isInside(child, parent, platform) {
  const api = pathApi(platform);
  const relative = api.relative(normalised(parent, platform), normalised(child, platform));
  return relative === '' || (!relative.startsWith('..') && !api.isAbsolute(relative));
}

function defaultRealpath(value) {
  try {
    return realpathSync(value);
  } catch {
    return null;
  }
}

/**
 * The real path of `value`, resolved through its nearest existing ancestor
 * when it does not exist yet, so a link anywhere above it is followed.
 */
function resolveThroughAncestor(value, realpath, platform) {
  const api = pathApi(platform);
  let current = normalised(value, platform);
  const tail = [];
  for (;;) {
    const real = realpath(current);
    if (real) return api.join(real, ...tail.reverse());
    const parent = api.dirname(current);
    if (parent === current) return api.join(current, ...tail.reverse());
    tail.push(api.basename(current));
    current = parent;
  }
}

function defaultIsDirectory(value) {
  try {
    return statSync(value).isDirectory();
  } catch {
    return false;
  }
}

/** The installer picks systemd exactly when this command succeeds (scripts/install.sh). */
function defaultUserManagerReachable(env) {
  const result = spawnSync('systemctl', ['--user', 'show-environment'], {
    env,
    stdio: 'ignore',
    timeout: 5000,
    windowsHide: true,
  });
  return result.status === 0;
}

function tryListen(port, host) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (error) => resolve(error.code ?? 'error'));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(null)));
  });
}

/** True when nothing listens on the port on either loopback address. */
export async function portFree(port) {
  if (await tryListen(port, '127.0.0.1')) return false;
  const v6 = await tryListen(port, '::1');
  return v6 === null || v6 === 'EADDRNOTAVAIL' || v6 === 'EAFNOSUPPORT';
}

/** The first executable named `name` on PATH, without running it. */
export function findOnPath(name, env, platform = process.platform) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const dirs = (key ? env[key] : '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const api = pathApi(platform);
  const names =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .filter(Boolean)
          .map((ext) => name + ext.toLowerCase())
      : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const file = api.join(dir, candidate);
      try {
        if (!statSync(file).isFile()) continue;
        if (platform !== 'win32') accessSync(file, constants.X_OK);
        return file;
      } catch {
        // Not here, or not executable.
      }
    }
  }
  return null;
}

/**
 * Checks the terminal the manual run will launch from. Every probe is
 * injectable so the tests never depend on the machine they run on.
 */
export async function checkAcceptanceEnvironment(input) {
  const env = input.env;
  const platform = input.platform ?? process.platform;
  const realpath = input.realpath ?? defaultRealpath;
  const isDirectory = input.isDirectory ?? defaultIsDirectory;
  const listDirectory = input.listDirectory ?? ((value) => readdirSync(value));
  const userManagerReachable = input.userManagerReachable ?? defaultUserManagerReachable;
  const isPortFree = input.portFree ?? portFree;
  const find = input.findOnPath ?? ((name) => findOnPath(name, env, platform));
  const ports = input.ports ?? ACCEPTANCE_PORTS;
  const api = pathApi(platform);
  const problems = [];
  const notes = [];
  const refuse = (id, message) => problems.push({ id, message });

  if (platform === 'darwin') {
    refuse(
      'platform',
      'This run is set up for Linux, WSL and Windows. On macOS the installer would load the ' +
        'launchd job dev.puddle.puddled, which has the same name as an installed daemon, and restart it.',
    );
  } else if (platform !== 'linux' && platform !== 'win32') {
    refuse('platform', `This run is set up for Linux, WSL and Windows, not ${platform}.`);
  }

  const agentKeys = Object.keys(env)
    .filter((key) => AGENT_SHELL.test(key) && env[key] !== undefined)
    .sort();
  if (agentKeys.length > 0) {
    refuse(
      'agent_shell',
      `This terminal belongs to a coding agent or a Puddle session (${agentKeys.join(', ')} set). ` +
        'Open a plain terminal. The daemon would pass these to every agent it starts, and Claude ' +
        'would then write no transcript it can resume.',
    );
  }

  if (env.CLAUDE_CONFIG_DIR !== undefined) {
    refuse(
      'claude_config_dir',
      'CLAUDE_CONFIG_DIR is set. Unset it. Each step names the account folder it uses.',
    );
  }

  const keys = API_KEYS.filter((key) => env[key] !== undefined);
  if (keys.length > 0) {
    refuse(
      'api_key',
      `${keys.join(' and ')} set. Unset ${keys.length > 1 ? 'them' : 'it'}, so the login checks ` +
        'and usage readings describe the subscriptions and not a key.',
    );
  }

  const home = env.HOME;
  const homeUsable = typeof home === 'string' && home !== '' && api.isAbsolute(home);
  let homeReason = null;
  if (!homeUsable) {
    homeReason = 'HOME is not set to an absolute folder. Set it to a new empty folder.';
  } else if (
    platform === 'win32' &&
    (!env.USERPROFILE || !samePath(env.USERPROFILE, home, platform))
  ) {
    homeReason =
      'USERPROFILE must name the same throwaway folder as HOME. Node reads USERPROFILE on Windows.';
  } else {
    const homeReal = realpath(home);
    if (!homeReal || !isDirectory(homeReal)) {
      homeReason = 'HOME does not exist. Create the throwaway folder first.';
    } else {
      const ownerReal = realpath(input.realHome) ?? input.realHome;
      if (samePath(homeReal, ownerReal, platform)) {
        homeReason =
          'HOME is your real home folder. Use a new empty folder, so the installer and Claude ' +
          'write nothing into your own home.';
      } else if (isInside(ownerReal, homeReal, platform)) {
        homeReason = 'HOME contains your real home folder. Use a new empty folder.';
      } else {
        let entries = null;
        try {
          entries = listDirectory(homeReal);
        } catch {
          // Reported below.
        }
        if (entries === null) {
          homeReason = 'HOME cannot be listed. Use a new empty folder.';
        } else if (entries.length > 0) {
          homeReason =
            'HOME is not empty. Use a new empty folder for every run, so no earlier install or ' +
            'linked .puddle folder can send the installer into a real Puddle home.';
        }
      }
    }
  }
  if (homeReason) refuse('home', homeReason);

  if (homeUsable) {
    const expected = api.join(home, '.puddle');
    if (!env.PUDDLE_HOME || !samePath(env.PUDDLE_HOME, expected, platform)) {
      refuse(
        'puddle_home',
        `PUDDLE_HOME must be ${expected}, the .puddle folder inside the throwaway HOME.`,
      );
    } else {
      const target = resolveThroughAncestor(env.PUDDLE_HOME, realpath, platform);
      const ownerPuddle = resolveThroughAncestor(
        api.join(input.realHome, '.puddle'),
        realpath,
        platform,
      );
      if (isInside(target, ownerPuddle, platform)) {
        refuse(
          'puddle_home',
          'PUDDLE_HOME resolves into your real Puddle home. Use a new empty folder outside it.',
        );
      }
    }
  }

  if (platform === 'linux' && (await userManagerReachable(env))) {
    refuse(
      'systemd_user',
      'The systemd user manager is reachable from this terminal. The installer would write its ' +
        'unit into the throwaway HOME but run systemctl --user enable --now and restart puddled ' +
        'against your real user manager, which restarts your real daemon if one is installed. ' +
        'Start this terminal with XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS unset.',
    );
  }

  const taken = [];
  for (const port of ports) if (!(await isPortFree(port))) taken.push(port);
  if (taken.length > 0) {
    refuse(
      'ports',
      `Port ${taken.join(' and ')} ${taken.length > 1 ? 'are' : 'is'} in use. Stop the real Puddle ` +
        'daemon and frontend from another terminal first.',
    );
  }

  const claude = find('claude');
  if (!claude) {
    refuse(
      'claude',
      'No claude on PATH. The daemon finds claude through this PATH, because the throwaway HOME ' +
        'hides ~/.local/bin. Add the folder that holds claude to PATH.',
    );
  } else {
    notes.push(`claude: ${claude}`);
  }

  if (env.DISABLE_AUTOUPDATER === undefined) {
    notes.push(
      'DISABLE_AUTOUPDATER is not set. Claude may update itself during the run, so record ' +
        'claude --version again at the end.',
    );
  }
  if (env.WSL_DISTRO_NAME !== undefined) notes.push('Running inside WSL.');

  return { problems, notes };
}

/** Appends one hook payload: chosen error fields as text, every other field by name only. */
export function recordHookPayload(text, out, now = () => new Date().toISOString()) {
  const recordedAt = now();
  let entry;
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('shape');
    entry = { recorded_at: recordedAt, keys: Object.keys(value).sort() };
    for (const field of RECORDED_FIELDS) {
      if (typeof value[field] === 'string')
        entry[field] = value[field].slice(0, RECORDED_TEXT_LIMIT);
    }
  } catch {
    entry = { recorded_at: recordedAt, unparsable: true, keys: [] };
  }
  try {
    appendFileSync(out, JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch {
    // A recorder must never disturb Claude's turn.
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Hook groups for an account's settings.json that call this script's recorder. */
export function recorderHooks(out, node = process.execPath, script = SCRIPT_PATH) {
  for (const value of [out, node, script]) {
    if (!path.isAbsolute(value)) throw new Error('recorder paths must be absolute');
  }
  const group = () => ({
    hooks: [
      {
        type: 'command',
        command: `${shellQuote(node)} ${shellQuote(script)} record ${shellQuote(out)}`,
      },
    ],
  });
  return { StopFailure: [group()], Notification: [group()] };
}

/**
 * Adds the recorder groups to one account's settings.json, after every hook
 * already there. Only a folder under the Puddle home's profiles is accepted,
 * and a linked, missing or corrupt settings file is refused unchanged.
 */
export function installRecorder(configDir, out, options = {}) {
  const puddleHome = options.puddleHome ?? process.env.PUDDLE_HOME;
  if (!puddleHome) throw new Error('PUDDLE_HOME is not set');
  const profiles = defaultRealpath(path.join(puddleHome, 'profiles'));
  const dir = defaultRealpath(configDir);
  if (!profiles || !dir || !isInside(dir, profiles, process.platform) || dir === profiles) {
    throw new Error('the account folder must be inside $PUDDLE_HOME/profiles');
  }
  const file = path.join(dir, 'settings.json');
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    throw new Error('settings.json is missing. Create the account in Puddle first.');
  }
  if (stat.isSymbolicLink()) throw new Error('settings.json is a link. It was left alone.');
  if (!stat.isFile()) throw new Error('settings.json is not a regular file');
  const text = readFileSync(file, 'utf8');
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    throw new Error('settings.json is not valid JSON. It was left alone.');
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('settings.json is not a JSON object. It was left alone.');
  }
  const hooks =
    settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
      ? settings.hooks
      : {};
  const wanted = recorderHooks(path.resolve(out), options.node, options.script);
  for (const [event, groups] of Object.entries(wanted)) {
    const current = Array.isArray(hooks[event]) ? hooks[event] : [];
    const command = groups[0].hooks[0].command;
    const present = current.some((group) =>
      (group?.hooks ?? []).some((hook) => hook?.command === command),
    );
    hooks[event] = present ? current : [...current, ...groups];
  }
  settings.hooks = hooks;
  const temporary = path.join(dir, `.settings.json.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(temporary, JSON.stringify(settings, null, 2) + '\n', {
    mode: stat.mode & 0o777,
    flag: 'wx',
  });
  try {
    options.beforeReplace?.();
    // Puddle's own writers (status hooks, the retention floor, the shared config)
    // replace this file too. A change since the read above would be lost, so refuse.
    if (!unchangedSince(file, stat, text)) {
      throw new Error('settings.json changed while the recorder was being added. Run it again.');
    }
    renameSync(temporary, file);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // Already gone.
    }
    throw error;
  }
}

function unchangedSince(file, before, text) {
  let now;
  try {
    now = lstatSync(file);
  } catch {
    return false;
  }
  return (
    now.isFile() &&
    now.ino === before.ino &&
    now.size === before.size &&
    now.mtimeMs === before.mtimeMs &&
    readFileSync(file, 'utf8') === text
  );
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > RECORDED_INPUT_LIMIT) return '';
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(args) {
  const [command = 'check', target] = args;
  if (command === 'check') {
    const result = await checkAcceptanceEnvironment({
      env: process.env,
      realHome: os.userInfo().homedir,
    });
    console.log('Account switching acceptance: environment check');
    for (const problem of result.problems)
      console.log(`  refused  ${problem.id}: ${problem.message}`);
    for (const note of result.notes) console.log(`  note     ${note}`);
    if (result.problems.length > 0) {
      console.log('Not safe to launch. Fix the refused items and run the check again.');
      process.exitCode = 1;
    } else {
      console.log('Safe to launch from this terminal.');
    }
    return;
  }
  if (command === 'record' && target) {
    recordHookPayload(await readStdin(), target);
    return;
  }
  if (command === 'recorder-hooks' && target) {
    console.log(JSON.stringify(recorderHooks(path.resolve(target)), null, 2));
    return;
  }
  if (command === 'install-recorder' && target && args[2]) {
    installRecorder(target, args[2]);
    console.log(`Recorder added to ${path.join(target, 'settings.json')}.`);
    return;
  }
  console.error(
    'usage: account-switching.mjs check | install-recorder <account folder> <out.jsonl> | ' +
      'recorder-hooks <out.jsonl> | record <out.jsonl>',
  );
  process.exitCode = 2;
}

const invoked = process.argv[1] ? defaultRealpath(process.argv[1]) : null;
if (invoked && pathToFileURL(invoked).href === import.meta.url) {
  await main(process.argv.slice(2));
}
