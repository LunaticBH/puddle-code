import { useEffect } from 'react';
import { useAgentLaunchDrafts } from '../../workspace/sessions/AgentLaunch';

/**
 * Takes the draft a new agent pane collected while its session started
 * (upstream's `AgentLaunch`) for the chat composer. A session has one owner of
 * that draft: in chat view the composer takes it, so the terminal's insert bar
 * never offers it as well. The composer then sends it through its own pending
 * record and idle-screen check, never by itself. Returns the new composer
 * text, or null when there is nothing to take.
 */
export function takeLaunchDraft(
  drafts: Map<string, string> | null,
  session: string,
  current: string,
): string | null {
  const text = drafts?.get(session);
  if (text === undefined) return null;
  drafts?.delete(session);
  if (!text.trim()) return null;
  return current ? `${current}\n${text}` : text;
}

/** Moves a launch draft into the chat composer's draft when it appears. */
export function useLaunchDraftInComposer(
  session: string,
  current: { readonly current: string },
  save: (text: string) => void,
): void {
  const drafts = useAgentLaunchDrafts();
  useEffect(() => {
    const text = takeLaunchDraft(drafts, session, current.current);
    if (text !== null) save(text);
  }, [drafts, session, current, save]);
}
