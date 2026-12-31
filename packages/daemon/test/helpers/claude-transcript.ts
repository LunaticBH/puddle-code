import { writeFile } from 'node:fs/promises';

/**
 * Synthetic Claude Code transcripts for chat-mode tests. Never copied from a
 * real conversation: every text is made up here or by the calling test. The
 * record and block shapes follow the structure-only survey
 * (`docs/history/reports/2026-12-06-claude-transcript-format.md`), not a real file.
 *
 * Conversation records (`user`, `assistant`, `system`, `attachment`) are
 * chained automatically: each one's `parentUuid` is the previous conversation
 * record's `uuid` unless the caller passes `parent`.
 */

export type ClaudeRecord = Record<string, unknown>;
export type ClaudeBlock = Record<string, unknown>;

export interface ChainOptions {
  uuid?: string;
  /** Parent uuid. Default: the previous conversation record. */
  parent?: string | null;
  at?: string;
  version?: string;
  /** Extra top-level keys, written last so they can override anything. */
  extra?: ClaudeRecord;
}

export interface AssistantOptions extends ChainOptions {
  messageId?: string;
  model?: string;
  stopReason?: string | null;
}

export const textBlock = (text: string): ClaudeBlock => ({ type: 'text', text });

export const thinkingBlock = (
  thinking: string,
  signature = 'synthetic-signature',
): ClaudeBlock => ({
  type: 'thinking',
  thinking,
  signature,
});

export const imageBlock = (data: string, mediaType = 'image/png'): ClaudeBlock => ({
  type: 'image',
  source: { type: 'base64', media_type: mediaType, data },
});

export const toolUseBlock = (id: string, name: string, input: unknown): ClaudeBlock => ({
  type: 'tool_use',
  id,
  name,
  input,
  caller: { type: 'direct' },
});

export const toolResultBlock = (
  toolUseId: string,
  content: string | ClaudeBlock[],
  isError?: boolean,
): ClaudeBlock => ({
  type: 'tool_result',
  tool_use_id: toolUseId,
  content,
  ...(isError === undefined ? {} : { is_error: isError }),
});

export class ClaudeTranscriptBuilder {
  readonly records: ClaudeRecord[] = [];
  private last: string | null = null;
  private counter = 0;
  private clock = Date.parse('2026-12-06T10:00:00.000Z');

  constructor(
    readonly sessionId = '00000000-0000-4000-8000-000000000001',
    readonly version = '2.1.303',
  ) {}

  /** The uuid of the newest conversation record. */
  get lastUuid(): string | null {
    return this.last;
  }

  nextUuid(): string {
    this.counter += 1;
    return `uuid-${String(this.counter).padStart(6, '0')}`;
  }

  private chain(type: string, body: ClaudeRecord, options: ChainOptions = {}): ClaudeRecord {
    const uuid = options.uuid ?? this.nextUuid();
    this.clock += 1000;
    const record: ClaudeRecord = {
      type,
      uuid,
      parentUuid: options.parent === undefined ? this.last : options.parent,
      isSidechain: false,
      timestamp: options.at ?? new Date(this.clock).toISOString(),
      sessionId: this.sessionId,
      version: options.version ?? this.version,
      cwd: '/synthetic/cwd',
      gitBranch: 'synthetic-branch',
      userType: 'external',
      entrypoint: 'cli',
      ...body,
      ...options.extra,
    };
    this.last = uuid;
    this.records.push(record);
    return record;
  }

  user(content: string | ClaudeBlock[], options: ChainOptions = {}): ClaudeRecord {
    return this.chain('user', { message: { role: 'user', content } }, options);
  }

  /** A user record carrying one tool result, linked to the assistant record that made the call. */
  toolResult(block: ClaudeBlock, source: string | null, options: ChainOptions = {}): ClaudeRecord {
    return this.chain(
      'user',
      {
        message: { role: 'user', content: [block] },
        ...(source ? { sourceToolAssistantUUID: source } : {}),
      },
      { parent: source ?? undefined, ...options },
    );
  }

  /**
   * The result Claude Code 2.1.303 writes for a call that never got one when
   * the conversation goes on, as after a switch stopped it (K20). Its shape
   * follows the binary's own builder, read as strings and not run: an error
   * result, the same text as `toolUseResult`, `toolDenialKind: "interrupted"`
   * and the call's assistant record as its source. The text is assumed.
   */
  interruptedResult(
    toolUseId: string,
    source: string | null,
    content = '[Request interrupted by user for tool use]',
    options: ChainOptions = {},
  ): ClaudeRecord {
    return this.toolResult(toolResultBlock(toolUseId, content, true), source, {
      ...options,
      extra: { toolUseResult: content, toolDenialKind: 'interrupted', ...options.extra },
    });
  }

  /**
   * The reply Claude Code 2.1.303 inserts after a user record that ends the
   * conversation when it goes on (K20), following the binary's own builder:
   * the model `<synthetic>`, the stop reason `stop_sequence`, zero usage, no
   * request id and one text block, "No response requested.".
   */
  noResponseReply(options: ChainOptions = {}): ClaudeRecord {
    return this.chain(
      'assistant',
      {
        message: {
          diagnostics: null,
          id: `synthetic-${this.counter + 1}`,
          container: null,
          model: '<synthetic>',
          role: 'assistant',
          stop_details: null,
          stop_reason: 'stop_sequence',
          stop_sequence: '',
          type: 'message',
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          content: [{ type: 'text', text: 'No response requested.' }],
          context_management: null,
        },
      },
      options,
    );
  }

  assistant(blocks: ClaudeBlock[], options: AssistantOptions = {}): ClaudeRecord {
    return this.chain(
      'assistant',
      {
        requestId: 'req_synthetic',
        message: {
          model: options.model ?? 'claude-synthetic',
          id: options.messageId ?? `msg_${this.counter + 1}`,
          type: 'message',
          role: 'assistant',
          content: blocks,
          stop_reason: options.stopReason === undefined ? 'end_turn' : options.stopReason,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      options,
    );
  }

  system(subtype: string, fields: ClaudeRecord = {}, options: ChainOptions = {}): ClaudeRecord {
    return this.chain('system', { subtype, level: 'info', ...fields }, options);
  }

  attachment(attachment: ClaudeRecord, options: ChainOptions = {}): ClaudeRecord {
    return this.chain('attachment', { attachment }, options);
  }

  /** A record outside the conversation tree, such as `custom-title` or `queue-operation`. */
  housekeeping(type: string, fields: ClaudeRecord = {}): ClaudeRecord {
    const record: ClaudeRecord = { type, sessionId: this.sessionId, ...fields };
    this.records.push(record);
    return record;
  }

  jsonl(): string {
    return this.records.map((record) => `${JSON.stringify(record)}\n`).join('');
  }

  async write(path: string): Promise<void> {
    await writeFile(path, this.jsonl());
  }
}
