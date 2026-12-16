/**
 * The agents whose adapters have a `chatTranscript` hook (roadmap D4), each
 * loaded on demand. The history worker indexes transcripts with these hooks
 * (memory and history M8a), and loads an adapter's transcript module only on
 * its first catch-up, never the whole adapter: an idle worker stays small. A
 * test checks this list against the adapters, so a new hook is never missed.
 */
import type { ChatTranscriptHooks } from './adapter.js';

const LOADERS: Readonly<Record<string, () => Promise<ChatTranscriptHooks>>> = {
  'claude-code': async () =>
    (await import('./claude-code/transcript/hooks.js')).claudeChatTranscript,
};

export const CHAT_TRANSCRIPT_AGENTS: readonly string[] = Object.keys(LOADERS);

/** The agent's transcript hooks, or null when it has none. */
export async function loadChatTranscript(agent: string): Promise<ChatTranscriptHooks | null> {
  const load = Object.hasOwn(LOADERS, agent) ? LOADERS[agent] : undefined;
  return load ? load() : null;
}
