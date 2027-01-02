import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  PEER_LIMIT_KEYS,
  PEER_SETTINGS_FEATURE,
  type PeerLimitKey,
  type PeerLimits,
  type PeerProtocol,
} from '@puddle/shared';
import { Disclosure } from '../../../components/ui/disclosure';
import { Input } from '../../../components/ui/input';
import { Switch } from '../../../components/ui/switch';
import {
  usePassiveSessionsSelect,
  usePatchProfileSettings,
  useProfileSettings,
} from '../../../lib/queries/queries';
import { toastError } from '../../../lib/transport/errors';
import { SettingRow } from '../parts';
import { stopSessionPeers } from '../../peers/peer-api';
import {
  PEER_SETTINGS_COPY,
  neverSkipPatch,
  peerLimitField,
  peerLimitPatch,
  peerOwnerOffered,
  peerRoots,
} from '../../peers/peer-view';

/**
 * "Let chats use other accounts" (peer agents X22, roadmap 3.15): the
 * profile's `peerControl` switch in the `HistorySkillRow` pattern, with a
 * closed disclosure for the optional limits (each an empty field that means no
 * limit, D25), "Never skip permission questions in chats a peer started" and
 * "Stop all peer chats". It shows from the settings the section already
 * reads and sends nothing until the owner changes something. Local and SSH
 * only, on a fork 105 host.
 */
export function PeerControlRow({
  profileId,
  protocol,
  remote,
}: {
  profileId: string | undefined;
  protocol: PeerProtocol | null | undefined;
  remote: boolean;
}) {
  const offered = peerOwnerOffered(protocol, remote, PEER_SETTINGS_FEATURE);
  const settings = useProfileSettings(profileId);
  const patch = usePatchProfileSettings(profileId ?? '');
  // The limit fields are in the page at once, so they show in the frame the disclosure opens.
  // Only the stop line, which reads the session list, waits until it is open.
  const [open, setOpen] = useState(false);
  // Before settings load the value is unknown, and showing it as off would be false.
  if (!offered || !settings.data) return null;
  const enabled = settings.data.peerControl === true;
  const limits = settings.data.peerLimits;
  const save = (body: Record<string, unknown>) =>
    patch.mutate(body, { onError: (e) => toastError(e) });
  return (
    <SettingRow
      label={PEER_SETTINGS_COPY.label}
      description={enabled ? PEER_SETTINGS_COPY.on : PEER_SETTINGS_COPY.off}
      htmlFor="peer-control"
      detail={
        <Disclosure
          data-peer-limits=""
          className="mt-1 text-xs"
          summary={PEER_SETTINGS_COPY.limitsSummary}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <div className="flex flex-col gap-1 py-2 pl-4">
            <p className="text-fg-muted">{PEER_SETTINGS_COPY.limitsNote}</p>
            {PEER_LIMIT_KEYS.map((key) => (
              <LimitField key={key} limitKey={key} limits={limits} onSave={save} />
            ))}
            <label className="flex items-center gap-4 py-1.5">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-fg">{PEER_SETTINGS_COPY.neverSkip}</span>
                <span className="text-fg-muted">{PEER_SETTINGS_COPY.neverSkipDescription}</span>
              </span>
              <Switch
                data-peer-never-skip=""
                checked={limits.neverSkip === true}
                disabled={patch.isPending}
                onCheckedChange={(v) => save(neverSkipPatch(v))}
              />
            </label>
            {open ? <StopAllPeers /> : null}
          </div>
        </Disclosure>
      }
    >
      <Switch
        id="peer-control"
        checked={enabled}
        disabled={patch.isPending}
        onCheckedChange={(v) => save({ peerControl: v })}
      />
    </SettingRow>
  );
}

/**
 * One limit: an empty field means no limit. It saves on blur or Enter, an
 * emptied field clears the limit, and a value Puddle refuses shows why and
 * keeps the stored value.
 */
function LimitField({
  limitKey,
  limits,
  onSave,
}: {
  limitKey: PeerLimitKey;
  limits: PeerLimits;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const stored = peerLimitField(limits, limitKey);
  const [draft, setDraft] = useState(stored);
  const [error, setError] = useState<string | null>(null);
  // Another window or a reload changes the stored value.
  useEffect(() => setDraft(stored), [stored]);
  const copy = PEER_SETTINGS_COPY.limits[limitKey];
  const id = `peer-limit-${limitKey}`;
  const commit = () => {
    const result = peerLimitPatch(limits, limitKey, draft);
    if (result === null) {
      setError(null);
      setDraft(stored);
      return;
    }
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setError(null);
    onSave(result);
  };
  return (
    <div className="flex flex-col gap-0.5 py-1">
      {/* A narrow section puts the field under its label rather than over it. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <label htmlFor={id} className="min-w-0 flex-1 basis-32 text-fg">
          {copy.label}
        </label>
        <Input
          id={id}
          data-peer-limit={limitKey}
          inputMode="numeric"
          className="h-7 w-24 max-w-full shrink-0 text-xs"
          placeholder={copy.placeholder}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              setDraft(stored);
              setError(null);
            }
          }}
        />
      </div>
      {error !== null ? <p className="text-warning">{error}</p> : null}
    </div>
  );
}

/**
 * "Stop all peer chats": one owner stop at the root of each tree that holds a
 * live peer chat, from the session list the window already holds. The stop
 * reaches every chat below each root (fork 110). Absent when none runs.
 */
function StopAllPeers() {
  const qc = useQueryClient();
  const roots = usePassiveSessionsSelect(peerRoots).data ?? [];
  const [pending, setPending] = useState(false);
  const stop = () => {
    setPending(true);
    Promise.all(roots.map((root) => stopSessionPeers(root)))
      .then(() => qc.invalidateQueries({ queryKey: ['sessions'] }))
      .catch(toastError)
      .finally(() => setPending(false));
  };
  return (
    <div className="flex items-center gap-4 py-1.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-fg">{PEER_SETTINGS_COPY.stopAll}</span>
        <span className="text-fg-muted">
          {roots.length === 0
            ? PEER_SETTINGS_COPY.stopAllNone
            : PEER_SETTINGS_COPY.stopAllDescription}
        </span>
      </span>
      <button
        type="button"
        data-peer-stop-all=""
        disabled={pending || roots.length === 0}
        onClick={stop}
        className="shrink-0 rounded-sm px-2 py-1 text-fg-secondary transition-colors hover:bg-elevated hover:text-fg disabled:opacity-50"
      >
        {PEER_SETTINGS_COPY.stopAll}
      </button>
    </div>
  );
}
