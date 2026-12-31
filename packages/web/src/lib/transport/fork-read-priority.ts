/**
 * Fork reads that a person waits on while the SSH queue paces background work:
 * a chat's transcript pages and the move dialog's review. They queue with the
 * session lists, ahead of sidebar polls, and still give way to restoration and
 * terminal replay like every paced read.
 */
const FOREGROUND = /^\/api\/sessions\/[^/]+\/(?:transcript|migrate\/preflight)$/;

export function forkForegroundRead(route: string): boolean {
  return FOREGROUND.test(route);
}
