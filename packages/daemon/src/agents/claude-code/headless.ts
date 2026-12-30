import { inspectClaudeJob } from './jobs/store.js';
import { AgentLaunchError } from '../launch-error.js';
import type { LifecycleLaunchContext } from '../adapter.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { prepareHeadless } from '../headless/control.js';
import { record, type HeadlessDriver } from '../headless/codec.js';
import { launchSettingsArgs } from './launch-settings.js';
import { claudeLaunchOptionArgs } from './launch-options.js';
import { CLAUDE_TURN_ERRORS } from './turn-errors.js';
import { claudeAccountEnv, withAgentViewOff } from './agent-view.js';

/** Flags checked against Claude Code 2.1.300; result events follow its print protocol. */
export function claudeDriver(context: LifecycleLaunchContext): HeadlessDriver {
  return {
    binary: 'claude',
    // Agent view off in every turn (peer agents X53, agent-view.ts).
    env: claudeAccountEnv(context.account.config_dir),
    command: (ref, prompt, schema) => ({
      args: [
        ...(context.opts.commandArgs ?? []),
        '--print',
        '--verbose',
        '--output-format',
        'stream-json',
        ...(ref ? ['--resume', ref] : ['--session-id', context.opts.sessionId]),
        // The daemon writes it per Puddle session, so every turn reads the current one.
        ...launchSettingsArgs(context.account.config_dir, context.opts.sessionId),
        ...(context.opts.skipPermissions ? ['--dangerously-skip-permissions'] : []),
        ...claudeLaunchOptionArgs(context.opts),
        ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
      ],
      stdin: prompt,
    }),
    decoder: () => (event) => {
      // Subagent messages must never bind or complete the parent ask.
      if (event['parent_tool_use_id']) return {};
      const ref = typeof event['session_id'] === 'string' ? event['session_id'] : undefined;
      if (event['type'] === 'system' && event['subtype'] === 'init') return { ref };
      if (event['type'] === 'assistant') {
        const content = record(event['message'])['content'];
        return {
          text: Array.isArray(content)
            ? content
                .map(record)
                .filter((p) => p['type'] === 'text')
                .map((p) => String(p['text'] ?? ''))
                .join('') + '\n'
            : undefined,
        };
      }
      if (event['type'] !== 'result') return {};
      if (event['is_error'] || event['subtype'] !== 'success')
        return {
          error: String(event['result'] ?? JSON.stringify(event['errors'] ?? 'Claude turn failed')),
        };
      // A denied tool is not silently reported as successful autonomous work.
      // A peer ask reads this text as permission_needed (X47).
      if (Array.isArray(event['permission_denials']) && event['permission_denials'].length)
        return { error: CLAUDE_TURN_ERRORS.permissionNeeded };
      return {
        ref,
        complete: true,
        reply:
          event['structured_output'] !== undefined
            ? JSON.stringify(event['structured_output'])
            : String(event['result'] ?? ''),
      };
    },
  };
}

export async function prepareClaudeHeadless(context: LifecycleLaunchContext) {
  const job = context.resumeRef
    ? await inspectClaudeJob(context.account.config_dir, context.resumeRef, context.env)
    : null;
  if (job && (job.pid !== null || !['done', 'failed', 'stopped'].includes(job.state)))
    throw new AgentLaunchError(
      'A Claude-owned background job requires its interactive attachment; refusing duplicate headless execution',
    );
  if (
    !(await lifecycleVersionAtLeast(
      'claude',
      ['--version'],
      [2, 1, 300],
      withAgentViewOff({ ...context.env }),
    ))
  )
    throw new Error('Claude Code 2.1.300+ is required for headless mode');
  return prepareHeadless(context, claudeDriver(context));
}
