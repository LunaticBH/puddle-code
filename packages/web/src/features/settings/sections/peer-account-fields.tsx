import { useEffect, useState } from 'react';
import { PEER_ACCESS, PEER_NOTE_MAX_CHARS, type Account, type PeerAccess } from '@puddle/shared';
import { Input } from '../../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { usePatchAccount } from '../../../lib/queries/queries';
import { toastError } from '../../../lib/transport/errors';
import {
  PEER_ACCESS_LABELS,
  PEER_ACCOUNT_COPY,
  accountPeerFields,
  peerNotePatch,
} from '../../peers/peer-view';

/**
 * An account's peer fields (peer agents X22, roadmap 3.15): the select
 * "Peers" and a note of at most 280 characters, each prefilled with the
 * account's real value and never with suggested text. The select saves on
 * choice, the note on blur or Enter, and Escape puts the note back. Local and
 * SSH only, on a fork 105 host: the caller decides.
 */
export function PeerAccountFields({ account }: { account: Account }) {
  const patch = usePatchAccount();
  const fields = accountPeerFields(account);
  const [note, setNote] = useState(fields.note);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setNote(fields.note), [fields.note]);
  const accessId = `peer-access-${account.id}`;
  const noteId = `peer-note-${account.id}`;
  const commitNote = () => {
    const result = peerNotePatch(account.peer_note, note);
    if (result === null) {
      setError(null);
      return;
    }
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setError(null);
    patch.mutate(
      { id: account.id, ...result },
      {
        onError: (e) => {
          toastError(e);
          setNote(fields.note);
        },
      },
    );
  };
  return (
    <div data-peer-account={account.id} className="flex flex-col gap-1 pt-1.5 text-xs">
      {/* Each field wraps under its label in a narrow section, never past its edge. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label htmlFor={accessId} className="w-28 shrink-0 text-fg-secondary">
          {PEER_ACCOUNT_COPY.access}
        </label>
        <Select
          value={fields.access ?? undefined}
          onValueChange={(value) =>
            patch.mutate(
              { id: account.id, peer_access: value as PeerAccess },
              { onError: (e) => toastError(e) },
            )
          }
        >
          <SelectTrigger
            id={accessId}
            data-peer-access-select=""
            className="h-7 w-48 max-w-full text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PEER_ACCESS.map((access) => (
              <SelectItem key={access} value={access} data-peer-access={access}>
                {PEER_ACCESS_LABELS[access]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <label htmlFor={noteId} className="w-28 shrink-0 pt-1 text-fg-secondary">
          {PEER_ACCOUNT_COPY.note}
        </label>
        <div className="flex min-w-0 flex-1 basis-32 flex-col gap-0.5">
          <Input
            id={noteId}
            data-peer-note=""
            className="h-7 text-xs"
            maxLength={PEER_NOTE_MAX_CHARS * 2}
            placeholder={fields.placeholder}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={commitNote}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                setNote(fields.note);
                setError(null);
              }
            }}
          />
          <span className="text-fg-muted">{PEER_ACCOUNT_COPY.noteDescription}</span>
          {error !== null ? <span className="text-warning">{error}</span> : null}
        </div>
      </div>
    </div>
  );
}
