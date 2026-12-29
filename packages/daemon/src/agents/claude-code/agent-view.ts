import { setEnv } from '@puddle/shared/node/platform';

/**
 * Claude Code's agent view is off in every Claude Code process Puddle starts
 * (peer agents X53, D40).
 *
 * Real run 7 (2026-12-29, Claude Code 2.1.303 on Windows, no variable set): the
 * composer's footer offered "← for agents", and Left in an empty composer moved
 * the running conversation "to the background". Claude Code then started
 * `claude daemon run --origin transient` outside the process tree Puddle
 * launched, ran the turn on in a fork under a new native id and opened its own
 * list of sessions. The chat read `running` for good, the fork showed as a new
 * placement, and the supervisor outlived Stop.
 *
 * Claude Code's documentation (agent view, environment variable, settings and
 * keybinding pages, read 2026-12-29) calls the feature agent view and its
 * process the supervisor, one for each config directory, started the first
 * time a session goes to the background or agent view opens. It names two
 * switches: the variable `CLAUDE_CODE_DISABLE_AGENT_VIEW=1` and the setting
 * `disableAgentView: true`. Both turn off `claude agents`, `--bg`,
 * `/background` and the on-demand supervisor. Neither page names the Left
 * shortcut. The global config key `leftArrowOpensAgents` lives in the
 * account's `.claude.json`, which Puddle never writes for this, and the Left
 * gesture has no keybinding action. So Puddle sets the variable only: no
 * settings file, no keybindings file.
 *
 * Checked on a real CLI (real run 8, 2026-12-29, Claude Code 2.1.303 on
 * Windows): with the variable the footer no longer offers the shortcut, Left in
 * an empty composer starts nothing, at idle and during a turn, and no
 * supervisor runs. Not checked: Linux, and that a Claude Code too old to know
 * the variable is unaffected (XF30, XM25).
 *
 * An independent runtime owner builds its agent's environment from the adapter
 * copy in its own pinned runtime release, not the daemon's. So its chat gets the
 * variable only once the runtime default runs a release with this change and
 * the chat is then restarted. The sign-in terminal, the short checks and the
 * legacy owner get it as soon as the daemon is upgraded.
 */
const NAME = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';

/** The one variable and value, for a layer merged over others. */
export const CLAUDE_AGENT_VIEW_OFF: Readonly<Record<string, string>> = Object.freeze({
  [NAME]: '1',
});

/** Claude Code's own variables for a process Puddle starts in one account. */
export function claudeAccountEnv(configDir: string): Record<string, string> {
  return { CLAUDE_CONFIG_DIR: configDir, ...CLAUDE_AGENT_VIEW_OFF };
}

/**
 * `env` with the variable set, replacing any other value. On Windows, where
 * names are case-insensitive, every other spelling goes. Changes and returns
 * `env`.
 */
export function withAgentViewOff<T extends Record<string, string | undefined>>(
  env: T,
  platform: NodeJS.Platform = process.platform,
): T {
  setEnv(env, NAME, '1', platform);
  return env;
}
