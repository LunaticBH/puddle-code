import { z } from 'zod';

// Split user-entered arguments without a shell. Quotes group literal text;
// backslash escapes the next character outside single quotes. Nothing expands.
export function commandFlagArgs(text: string): string[] {
  const args: string[] = [];
  let value = '';
  let quote = '';
  let escaped = false;
  let started = false;
  for (const char of text) {
    if (escaped) {
      value += char;
      escaped = false;
    } else if (char === '\\' && quote !== "'") {
      escaped = true;
      started = true;
    } else if (quote) {
      if (char === quote) quote = '';
      else value += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(value);
      value = '';
      started = false;
    } else {
      value += char;
      started = true;
    }
  }
  if (quote || escaped) throw new Error('Finish the quoted or escaped argument.');
  if (started) args.push(value);
  if (args.length && !/^-[a-zA-Z-]/.test(args[0]!))
    throw new Error('Enter flags beginning with a dash. Omit the executable name.');
  if (args.length > 64) throw new Error('Enter at most 64 arguments.');
  return args;
}

// These options control Puddle's PTY, session identity, or permission opt-in.
// Match option=value and attached short values as well as separate argv entries.
const managedOptions: Record<string, string[]> = {
  codex: [
    '--dangerously-bypass-approvals-and-sandbox',
    '--yolo',
    '--sandbox',
    '-s',
    '--ask-for-approval',
    '-a',
    '--remote',
    '--remote-auth-token-env',
    '--cd',
    '-C',
    '--last',
    '--no-daemon',
  ],
  'claude-code': [
    '--dangerously-skip-permissions',
    '--allow-dangerously-skip-permissions',
    '--permission-mode',
    '--settings',
    '--allowedTools',
    '--allowed-tools',
    '--session-id',
    '--resume',
    '-r',
    '--continue',
    '-c',
    '--fork-session',
    '--print',
    '-p',
    '--output-format',
    '--input-format',
  ],
  'gemini-cli': [
    '--yolo',
    '-y',
    '--approval-mode',
    '--approvalMode',
    '--allowed-tools',
    '--allowedTools',
    '--policy',
    '--session-id',
    '--resume',
    '-r',
    '--prompt',
    '-p',
    '--prompt-interactive',
    '-i',
    '--output-format',
    '-o',
  ],
  opencode: [
    '--auto',
    '--session',
    '-s',
    '--continue',
    '-c',
    '--fork',
    '--attach',
    '--standalone',
    '--prompt',
    '--format',
  ],
};

export function validateAgentCommandFlags(agent: string, args: string[]): string | undefined {
  for (const [index, arg] of args.entries()) {
    const option = arg.split('=', 1)[0]!;
    const reserved = managedOptions[agent]?.find(
      (flag) => option === flag || (flag.length === 2 && arg.startsWith(flag)),
    );
    if (reserved || arg === '--') return `Puddle manages ${reserved ?? '--'} for this agent.`;
    if (agent === 'codex' && (arg.startsWith('-c') || option === '--config')) {
      const config =
        arg === '-c' || arg === '--config'
          ? args[index + 1]
          : arg.replace(/^(?:-c=?|--config=)/, '');
      if (
        config &&
        /^(?:approval_policy|sandbox_mode|permissions|default_permissions|thread_unload_delay_secs)(?:[.=]|\s|$)/.test(
          config,
        )
      )
        return 'Puddle manages this Codex permission or lifecycle setting.';
    }
  }
}
export function commandFlagsSchema(agent: string) {
  return z.object({
    flags: z
      .string()
      .max(4096)
      .refine((text) => !text.includes('\0'), 'Arguments cannot contain a NUL character.')
      .superRefine((text, ctx) => {
        try {
          const issue = validateAgentCommandFlags(agent, commandFlagArgs(text));
          if (issue) ctx.addIssue({ code: 'custom', message: issue });
        } catch (error) {
          ctx.addIssue({ code: 'custom', message: (error as Error).message });
        }
      }),
  });
}

export type AgentCommandFlags = z.infer<ReturnType<typeof commandFlagsSchema>>;
