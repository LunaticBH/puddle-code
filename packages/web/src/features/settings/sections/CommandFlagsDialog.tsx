import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  commandFlagsSchema,
  type AgentCommandFlags,
  type AgentType,
  type Account,
} from '@puddle/shared';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { api } from '../../../lib/transport/api';
import { toastError } from '../../../lib/transport/errors';

export interface CommandFlagScope {
  agent: AgentType;
  account?: Account;
}

export function CommandFlagsDialog({
  profile,
  scope: { agent, account },
  onClose,
}: {
  profile: string;
  scope: CommandFlagScope;
  onClose(): void;
}) {
  const client = useQueryClient();
  const url = `/api/profiles/${profile}/agents/${encodeURIComponent(agent.id)}/command-flags/${account?.id ?? 'default'}`;
  const key = ['command-flags', url];
  const current = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<AgentCommandFlags>('GET', url, undefined, signal),
  });
  const [draft, setDraft] = useState<string>();
  const flags = draft ?? current.data?.flags ?? '';
  const parsed = commandFlagsSchema(agent.id).safeParse({ flags });
  const issue = parsed.error?.issues[0]?.message;
  const save = useMutation({
    mutationFn: () => api<AgentCommandFlags>('PUT', url, { flags }),
    onSuccess: (result) => {
      client.setQueryData(key, result);
      onClose();
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{agent.display_name} command flags</DialogTitle>
          <DialogDescription>
            {account
              ? `Flags for ${account.label} follow this agent’s profile defaults.`
              : 'These defaults apply to every account for this agent in the current profile.'}{' '}
            Changes apply on the next launch or resume. Quote values containing spaces.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (current.data && !issue && !save.isPending) save.mutate();
          }}
        >
          <Input
            autoFocus
            aria-label="Command flags"
            value={flags}
            disabled={!current.data || save.isPending}
            onChange={(event) => setDraft(event.target.value)}
          />
          {current.error && <p role="alert">{current.error.message}</p>}
          {issue && <p role="alert">{issue}</p>}
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!current.data || flags === current.data.flags || !!issue || save.isPending}
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
