import { AppWindow, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { openBrowserLink } from '../ports/forward-link';
import type { ArtifactLink } from './artifact-links';

/**
 * An artifact on claude.ai that Claude linked to (chat-mode C19, roadmap 3.7),
 * one click from the chat. It opens the canonical address in the browser,
 * never inside Puddle. The link in the prose stays as it was. No border: a
 * soft fill that brightens on hover, as the code blocks have.
 */
export function ArtifactCard({ link }: { link: ArtifactLink }) {
  const open = () =>
    void openBrowserLink(link.url).catch(() => toast.error('Could not open the artifact.'));
  return (
    <button
      type="button"
      data-chat-artifact={link.kind}
      onClick={open}
      title={link.url}
      className="group flex w-full max-w-sm cursor-pointer items-center gap-2.5 rounded-md bg-elevated px-3 py-2 text-left transition-colors hover:bg-border/60 pointer-coarse:min-h-11"
    >
      <AppWindow aria-hidden className="size-4 shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-fg">
          {link.kind === 'code' ? 'Claude Code artifact' : 'Artifact'}
        </span>
        <span className="block truncate font-mono text-xs text-fg-muted">{link.id}</span>
      </span>
      <ExternalLink
        aria-hidden
        className="size-3.5 shrink-0 text-fg-muted transition-colors group-hover:text-fg"
      />
    </button>
  );
}
