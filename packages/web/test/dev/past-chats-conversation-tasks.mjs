/* global window, document, performance, requestAnimationFrame, PerformanceObserver, MutationObserver */

/** The dashboard, which the preview turns into its only project. */
export const atHome = () => ['/', '/project/0000000002'].includes(window.location.pathname);

/**
 * The long tasks of one warm push to the conversation view (memory and history M10b), shared by
 * `past-chats-conversation.mjs` and `past-chats-conversation-production.mjs`. The page must be at
 * home with the preview hook ready, after the view has opened once. The rule covers the push to
 * the header line's first frame, so a task counts when it started before that frame. The page of
 * messages renders after the header, once its reply comes: those tasks are returned apart. The
 * view's Back then returns home. Durations are whole milliseconds.
 */
export async function conversationPushTasks(page) {
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.__longTasks = [];
    window.__headerAt = null;
    window.__longTaskObserver?.disconnect();
    window.__longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        window.__longTasks.push({ start: entry.startTime, duration: entry.duration });
    });
    window.__longTaskObserver.observe({ type: 'longtask' });
    // The header line's first frame: the frame after its node is in the page.
    const watch = new MutationObserver(() => {
      if (!document.querySelector('[data-conversation-header] [data-conversation-agent]')) return;
      watch.disconnect();
      requestAnimationFrame(() => (window.__headerAt = performance.now()));
    });
    watch.observe(document.body, { childList: true, subtree: true });
    window.__previewConversation('claude-code', 'preview-conversation');
  });
  await page.waitForFunction(() => window.__headerAt !== null);
  await page.locator('[data-chat-pane="conversation"][data-chat-status="ready"]').waitFor();
  await page.waitForTimeout(500);
  const tasks = await page.evaluate(() => {
    window.__longTaskObserver.disconnect();
    const round = (task) => Math.round(task.duration);
    return {
      before: window.__longTasks.filter((task) => task.start < window.__headerAt).map(round),
      after: window.__longTasks.filter((task) => task.start >= window.__headerAt).map(round),
    };
  });
  await page.locator('[data-conversation-back]').click();
  await page.waitForFunction(atHome);
  await page.locator('[data-conversation-view]').waitFor({ state: 'detached' });
  return tasks;
}
