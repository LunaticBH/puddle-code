import { basename, dirname, join } from 'node:path';
import type { ChatTranscriptHooks } from '../../adapter.js';
import { claudeConflictCopyLabel } from '../share.js';
import { locateClaudeTranscript, isSafeClaudeRef } from './locate.js';
import { projectClaudeLine } from './project.js';
import { claudeChainLink, claudeLeafUuid, claudeSkipType } from './records.js';
import { CLAUDE_TRANSCRIPT_CHECKED, isUncheckedClaudeVersion } from './version.js';

/**
 * Claude Code's `chatTranscript` hook (roadmap chat-mode 3.2): where the
 * transcript is, how a line projects, the chain fields and the leaf a
 * `last-prompt` record names. Subagent files sit beside the transcript at
 * `<ref>/subagents/agent-<hex>.jsonl` (`transcript-format.md` section 3).
 */
export const claudeChatTranscript: ChatTranscriptHooks = {
  locate: (ref, account) => locateClaudeTranscript(account.config_dir, ref),
  transcriptName: (ref) => `${ref}.jsonl`,
  conflictCopyLabel: claudeConflictCopyLabel,
  subagentPath(transcriptPath, agentId) {
    if (!/^[0-9a-f]{1,64}$/.test(agentId)) return null;
    const name = basename(transcriptPath);
    if (!name.endsWith('.jsonl')) return null;
    const ref = name.slice(0, -'.jsonl'.length);
    if (!isSafeClaudeRef(ref)) return null;
    return join(dirname(transcriptPath), ref, 'subagents', `agent-${agentId}.jsonl`);
  },
  project: (line, cursor) => projectClaudeLine(line, cursor),
  skipType: claudeSkipType,
  chainLink: claudeChainLink,
  leafUuid: claudeLeafUuid,
  checkedVersion: CLAUDE_TRANSCRIPT_CHECKED,
  isUncheckedVersion: (version) => isUncheckedClaudeVersion(version, CLAUDE_TRANSCRIPT_CHECKED),
};
