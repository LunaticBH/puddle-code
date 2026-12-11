import type { ChatItem, ChatTool } from './state/turns';
import { ChatDisclosure, CutLine, DetailText } from './ChatDisclosure';
import { groupOpenKey, toolOpenKey } from './open-state';
import { SubagentGroup } from './SubagentGroup';
import {
  TOOL_TEXT,
  activityHeadline,
  inputPreview,
  resultPreview,
  toolLabel,
  toolState,
} from './tool-summary';

const STATE_TEXT = {
  running: 'Running',
  done: null,
  failed: 'Failed',
  interrupted: 'Interrupted',
  stopped: 'Stopped',
} as const;

/**
 * Consecutive tool calls and their results (chat-mode C13, roadmap 3.7): one
 * closed line naming what Claude did, which opens to one closed line per tool,
 * which opens to the input and result the daemon kept. Parallel calls read as
 * one group. A preview the daemon cut says so, and the terminal holds the rest.
 */
export function ActivityGroup({ item }: { item: Extract<ChatItem, { kind: 'activity' }> }) {
  // A lone call is its own line: a group around it would repeat its name. When
  // a second call joins, React mounts the call's line again inside the group,
  // so open state and focus live in the list's store, keyed by call.
  if (item.tools.length === 1) return <ToolDetails tool={item.tools[0]!} itemId={item.id} />;
  const headline = activityHeadline(item.tools);
  return (
    <ChatDisclosure
      data-chat-item={item.id}
      data-chat-item-kind="activity"
      summary={headline}
      title={headline}
      openKey={groupOpenKey(item.id)}
      openMembers={item.tools.map((tool) => toolOpenKey(tool.id))}
    >
      {item.tools.map((tool) => (
        <ToolDetails key={tool.id} tool={tool} />
      ))}
    </ChatDisclosure>
  );
}

/** One call with its result. `itemId` marks a lone call that stands for its whole group. */
function ToolDetails({ tool, itemId }: { tool: ChatTool; itemId?: string }) {
  const label = toolLabel(tool.call);
  const state = toolState(tool);
  const stateText = STATE_TEXT[state];
  const input = tool.call ? inputPreview(tool.call) : null;
  const result = tool.result ? resultPreview(tool.result) : null;
  return (
    <ChatDisclosure
      data-chat-item={itemId}
      data-chat-item-kind={itemId === undefined ? undefined : 'activity'}
      data-chat-tool={tool.id}
      data-chat-tool-state={state}
      summary={stateText ? `${label.text}. ${stateText}` : label.text}
      title={label.title ?? label.text}
      openKey={toolOpenKey(tool.id)}
    >
      {input ? (
        <>
          <DetailText label={TOOL_TEXT.input} text={input.text} />
          {input.cut ? <CutLine /> : null}
        </>
      ) : (
        <p className="text-fg-muted">{TOOL_TEXT.noCall}</p>
      )}
      {result ? (
        <>
          {result.notes.length > 0 ? (
            <p className="text-fg-muted">{result.notes.join('. ')}</p>
          ) : null}
          <DetailText label={TOOL_TEXT.result} text={result.text || TOOL_TEXT.emptyResult} />
          {result.cut ? <CutLine /> : null}
        </>
      ) : (
        <p className="text-fg-muted">
          {state === 'stopped' ? TOOL_TEXT.stoppedResult : TOOL_TEXT.noResult}
        </p>
      )}
      {/* A subagent's own conversation, below what it returned (C18). */}
      <SubagentGroup tool={tool} />
    </ChatDisclosure>
  );
}
