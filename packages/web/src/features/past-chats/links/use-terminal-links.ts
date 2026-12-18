import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { usePastChatsOffered } from '../archive/use-availability';
import { createTerminalLinkToasts } from './terminal-toast';
import { usePastChatLinkOpener } from './use-opener';

/** The terminals' one owner in their opener. */
const OWNER = 'terminal';

/**
 * The one opener of links to past chats in the workspace's terminals (memory
 * and history M10e): a second instance of M10c's opener, owned by `Workspace`,
 * apart from the chat prose's. Each status shows as one toast, which replaces
 * the last (`createTerminalLinkToasts`). It goes with the workspace: its lookup
 * is aborted and its toast dismissed.
 *
 * `projectOf` names a session's project, or null. A click's `home()` is the
 * clicked terminal's own session route, so a pane that pushes its route on the
 * press does not count as the owner moving on. Returns `open(session, text)`
 * while the host offers links, else undefined.
 */
export function useTerminalPastChatLinks(
  projectOf: (session: string) => string | null,
): ((session: string, text: string) => void) | undefined {
  const home = useRef<string | null>(null);
  const opener = usePastChatLinkOpener(() => home.current);
  const projectOfRef = useRef(projectOf);
  projectOfRef.current = projectOf;
  const { links } = usePastChatsOffered();

  useEffect(() => {
    const toasts = createTerminalLinkToasts({
      show(id, shown, closed) {
        toast(shown.message, {
          id,
          duration: shown.duration,
          action:
            shown.action === null
              ? undefined
              : { label: shown.action, onClick: () => opener.openConversation(OWNER) },
          onAutoClose: closed,
          onDismiss: closed,
        });
      },
      dismiss: (id) => toast.dismiss(id),
    });
    const unsubscribe = opener.subscribe(OWNER, () => toasts.update(opener.statusOf(OWNER)));
    return () => {
      unsubscribe();
      opener.release(OWNER);
      toasts.close();
    };
  }, [opener]);

  const open = useCallback(
    (session: string, text: string) => {
      const project = projectOfRef.current(session);
      home.current = project === null ? null : `/project/${project}/session/${session}`;
      opener.open(OWNER, text);
    },
    [opener],
  );
  return links ? open : undefined;
}
