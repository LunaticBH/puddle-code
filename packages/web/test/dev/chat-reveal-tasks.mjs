/* global window, document, requestAnimationFrame, PerformanceObserver, performance */

// The long tasks of a chat reveal (memory and history M10a), shared by `chat-reveal.mjs` (the
// preview's development build) and `chat-reveal-production.mjs` (a production build of it).

/**
 * From a `__previewChatReveal` call until `until` matches (or 600 ms pass when it is null), with
 * 100 ms more for a task that ends after it: the longest long task in ms (0 when none passed
 * 50 ms), whether `until` matched, and the time in ms from the call until it did.
 */
export const longestTask = (page, path, session, cursor, until) =>
  page.evaluate(
    ([p, s, c, mark]) =>
      new Promise((resolve) => {
        const tasks = [];
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) tasks.push(entry.duration);
        });
        observer.observe({ type: 'longtask' });
        const started = performance.now();
        window.__previewChatReveal(p, s, c);
        const check = () => {
          const reached = mark !== null && document.querySelector(mark) !== null;
          const elapsed = performance.now() - started;
          if (reached || elapsed > 600) {
            setTimeout(() => {
              observer.disconnect();
              resolve({
                longest: Math.round(Math.max(0, ...tasks)),
                reached,
                elapsed: Math.round(elapsed),
              });
            }, 100);
          } else requestAnimationFrame(check);
        };
        check();
      }),
    [path, session, cursor, until],
  );

/**
 * Three router pushes whose reveal names another session (so the workspace does nothing with
 * it) and three reveals of `session`, taken in turn on a warm pane. Each reveal alternates
 * between two cursors so each one changes the window, and must reach its highlight.
 */
export async function revealTasks(page, { path, session, cursors }) {
  const pushes = [];
  const reveals = [];
  const times = [];
  for (let run = 0; run < 3; run += 1) {
    pushes.push((await longestTask(page, path, 'another-session', cursors[0], null)).longest);
    await page.waitForTimeout(300);
    // An earlier reveal's fill has faded, so only this reveal's fill ends the measurement.
    await page.locator('[data-chat-revealed]').waitFor({ state: 'detached', timeout: 4000 });
    const shown = await longestTask(page, path, session, cursors[run % 2], '[data-chat-revealed]');
    if (!shown.reached) throw new Error(`reveal ${run + 1} reached no highlight within 600 ms`);
    reveals.push(shown.longest);
    times.push(shown.elapsed);
    // The fade ends and clears its mark before the next run looks for one.
    await page.waitForTimeout(1800);
  }
  const median = (values) => [...values].sort((a, b) => a - b)[1];
  return { pushes, reveals, times, push: median(pushes), reveal: median(reveals) };
}
