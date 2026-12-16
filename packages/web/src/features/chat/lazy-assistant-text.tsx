import { lazy, Suspense } from 'react';

// Markdown-it, KaTeX and its stylesheet load with the first chat that shows
// Claude's prose, never with the workspace.
const Inner = lazy(() =>
  import('./AssistantText').then((module) => ({ default: module.AssistantText })),
);

/**
 * Claude's prose in the chat (`AssistantText`), loaded on first use. Until its
 * chunk arrives the source shows as plain text, so nothing is hidden.
 */
export function LazyAssistantText({
  source,
  previews,
}: {
  source: string;
  /** False keeps fenced HTML and SVG as code (`AssistantText`). */
  previews?: boolean;
}) {
  return (
    <Suspense
      fallback={
        <div data-chat-prose-loading="" className="chat-prose chat-prose-loading">
          {source}
        </div>
      }
    >
      <Inner source={source} previews={previews} />
    </Suspense>
  );
}
