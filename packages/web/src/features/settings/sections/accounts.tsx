import { useEffect, useRef, useState } from 'react';
import { KeyRound, Pencil, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { toastError } from '../../../lib/transport/errors';
import { supportsApplicationFeature, type Account, type AgentType } from '@puddle/shared';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { HintInput } from '../../../components/ui/hint-input';
import { Input } from '../../../components/ui/input';
import { Switch } from '../../../components/ui/switch';
import {
  useAccounts,
  useAgents,
  useCreateAccount,
  useDaemonVersion,
  useDeleteAccount,
  useDirSuggestions,
  usePatchAccount,
  useProfileSettings,
} from '../../../lib/queries/queries';
import { useDebouncedValue } from '../../../lib/hooks/use-debounced-value';
import { LoginDialog } from '../../accounts/LoginDialog';
import { useLoginFlow } from '../../accounts/login-flow';
import { loginWatchSupported, verifyAccounts, verifyDue } from '../../accounts/login-watch';
import { accountImportCopy } from '../../accounts/account-import';
import { browserTransport } from '../../../lib/transport/browser-transport';
import { useCurrentProfileId } from '../../profile/profile-store';
import { CommandFlagsDialog, type CommandFlagScope } from './CommandFlagsDialog';
import { SectionTitle, SettingRow } from '../parts';
import { ParityPanel } from './parity/ParityPanel';
import { supportsProfileParity } from './parity/parity';
import { singleAccountCopy } from '../../accounts/single-account';
import { PEER_SETTINGS_FEATURE } from '@puddle/shared';
import { peerOwnerOffered, peerRemote } from '../../peers/peer-view';
import { PeerAccountFields } from './peer-account-fields';

/**
 * The one way to add an account (SPEC §11). The import directory is OPTIONAL:
 * leave it blank for a fresh puddle-owned account, or point it at an existing
 * config dir to copy that in. One dialogue rather than a label field plus two
 * buttons — the two paths differ by a single optional input, so presenting them
 * as separate commands only asked the user to decide something twice. An agent
 * the host says imports nothing (K22, fork 84) offers no folder, and the example
 * folder is the agent's own.
 */
function AddAccountDialog({
  agent,
  profileId,
  protocol,
  onClose,
  onCreated,
}: {
  agent: AgentType;
  profileId: string;
  protocol: Parameters<typeof accountImportCopy>[1];
  onClose: () => void;
  /** `imported` distinguishes the two follow-ups: log in, or say credentials may not have travelled. */
  onCreated: (account: Account, imported: boolean) => void;
}) {
  const create = useCreateAccount();
  const importCopy = accountImportCopy(agent, protocol);
  const single = singleAccountCopy(agent, 0);
  const [label, setLabel] = useState('');
  const [dir, setDir] = useState('');
  const debouncedDir = useDebouncedValue(dir, 150);
  const suggestions = useDirSuggestions(debouncedDir);
  const importDir = dir.trim();
  // A path is only checked when one is given at all — blank is the normal case.
  const dirValid = importDir === '' || importDir.startsWith('/') || importDir.startsWith('~');
  const ready = label.trim() !== '' && dirValid;

  const submit = () => {
    if (!ready || create.isPending) return;
    create.mutate(
      {
        profile_id: profileId,
        agent_type: agent.id,
        label: label.trim(),
        ...(importDir === '' ? {} : { import_dir: importDir }),
      },
      {
        onSuccess: (account) => {
          onClose();
          onCreated(account, importDir !== '');
        },
        onError: (e) => toastError(e),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Add {/^[aeiou]/i.test(agent.display_name) ? 'an' : 'a'} {agent.display_name} account
          </DialogTitle>
          <DialogDescription>
            {single.note === null
              ? 'Accounts are isolated config dirs under this profile. Naming one is enough'
              : `${single.note} Naming the account is enough`}{' '}
            — Puddle creates it and takes you straight to {agent.display_name}&rsquo;s login.
            {importCopy.offered &&
              ' To reuse an account you already have on this machine, give its config directory: it is copied in and the original is never touched.'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Input
            autoFocus
            placeholder="label, e.g. personal"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          {importCopy.offered && (
            <HintInput
              value={dir}
              onValueChange={setDir}
              placeholder={importCopy.placeholder}
              hints={(suggestions.data?.entries ?? []).map((e) => ({
                value: e.path,
                label: e.name,
              }))}
            />
          )}
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || create.isPending} onClick={submit}>
            <Plus />
            Add account
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccountRow({
  account,
  gateOpen,
  installed,
  peers = false,
  onEditFlags,
}: {
  account: Account;
  gateOpen: boolean;
  /** Shows the account's peer select and note (fork 105, local and SSH only, peer agents X22). */
  peers?: boolean;
  /** False when the agent's CLI is missing: logging in cannot possibly work. */
  installed: boolean;
  onEditFlags?: () => void;
}) {
  const login = useLoginFlow();
  const patch = usePatchAccount();
  const remove = useDeleteAccount();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Editable label: local while typing, saved on blur/Enter, reverted on Escape.
  const [label, setLabel] = useState(account.label);
  const labelRef = useRef<HTMLInputElement>(null);
  useEffect(() => setLabel(account.label), [account.label]);

  const commitLabel = () => {
    const next = label.trim();
    if (next === account.label) return;
    if (next === '') {
      setLabel(account.label);
      return;
    }
    patch.mutate(
      { id: account.id, label: next },
      {
        onError: (e) => {
          toastError(e);
          setLabel(account.label);
        },
      },
    );
  };

  return (
    <div className="rounded-md bg-surface px-3 py-2">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <input
              ref={labelRef}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onBlur={commitLabel}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                else if (e.key === 'Escape') {
                  setLabel(account.label);
                  e.currentTarget.blur();
                }
              }}
              aria-label="Account name"
              className="-mx-1 block w-full min-w-0 truncate rounded-sm bg-transparent px-1 py-0.5 text-sm text-fg transition-colors hover:bg-elevated focus:bg-elevated focus:outline-none"
            />
            {/* The name IS the editor, but nothing said so until it was hovered —
              the pencil is the standing hint, and clicking it starts the edit. */}
            <button
              type="button"
              title="Rename account"
              onClick={() => {
                labelRef.current?.focus();
                labelRef.current?.select();
              }}
              className="shrink-0 rounded-sm p-0.5 text-fg-muted transition-colors hover:bg-elevated hover:text-fg"
            >
              <Pencil className="size-3" />
              <span className="sr-only">Rename account</span>
            </button>
          </span>
          <span className={`text-2xs ${account.logged_in ? 'text-success' : 'text-warning'}`}>
            {account.logged_in ? 'logged in' : 'not logged in'}
          </span>
        </span>
        {gateOpen && (
          <label className="flex items-center gap-2 text-xs text-fg-secondary">
            skip prompts
            <Switch
              checked={account.skip_permissions_default}
              onCheckedChange={(checked) =>
                patch.mutate(
                  { id: account.id, skip_permissions_default: checked },
                  { onError: (e) => toastError(e) },
                )
              }
            />
          </label>
        )}
        {onEditFlags && (
          <Button
            size="icon"
            variant="ghost"
            title={`Command flags for ${account.label}`}
            aria-label={`Command flags for ${account.label}`}
            onClick={onEditFlags}
          >
            <SlidersHorizontal />
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          disabled={login.state.phase === 'pending' || !installed}
          onClick={() => login.start(account)}
        >
          <KeyRound />
          {account.logged_in ? 'Re-login' : 'Login'}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-7 text-fg-muted hover:text-danger"
          onClick={() => setConfirmingDelete(true)}
        >
          <Trash2 />
          <span className="sr-only">Delete account</span>
        </Button>
      </div>
      {peers && account.peer_access !== undefined ? <PeerAccountFields account={account} /> : null}
      {login.state.phase !== 'idle' && (
        <LoginDialog flow={login.state} onClose={login.close} onExit={login.exited} />
      )}
      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Delete <span className="text-fg">{account.label}</span>?
            </DialogTitle>
            <DialogDescription>
              Removes the account, its archived session history, and its credential directory — this
              logs the account out. Non-archived sessions block deletion.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(account.id, {
                  onSuccess: () => setConfirmingDelete(false),
                  onError: (e) => {
                    setConfirmingDelete(false);
                    toastError(e);
                  },
                })
              }
            >
              Delete account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** When this window last asked each profile's host to re-check its accounts (K21). */
const verified = new Map<string, number>();

/**
 * Opening Settings, Accounts asks the host to check the shown accounts again (K21, fork 83). The
 * section shows the stored flags at once: the request is not awaited, and changed flags arrive
 * as account change events. At most once a minute per profile, and never over a remote
 * transport, whose lease cannot reach the route.
 */
function useAccountsVerify(
  profileId: string | null,
  protocol: Parameters<typeof loginWatchSupported>[0],
) {
  const supported = loginWatchSupported(
    protocol,
    browserTransport() !== null && import.meta.env.MODE !== 'ui-preview',
  );
  useEffect(() => {
    if (!supported || profileId === null || !verifyDue(verified, profileId, Date.now())) return;
    verifyAccounts(profileId).catch(() => {
      // Best effort: the stored flags stay, and the next opening after a minute asks again.
    });
  }, [supported, profileId]);
}

export function AccountsSection() {
  const profileId = useCurrentProfileId();
  const agents = useAgents();
  const accounts = useAccounts(profileId ?? undefined);
  const settings = useProfileSettings(profileId ?? undefined);
  const version = useDaemonVersion();
  const flagsSupported = supportsApplicationFeature(version.data?.protocol, {
    major: 28,
    minor: 37,
  });
  const [flagScope, setFlagScope] = useState<CommandFlagScope | null>(null);
  const parity = supportsProfileParity(version.data?.protocol);
  useAccountsVerify(profileId ?? null, version.data?.protocol);
  const login = useLoginFlow();
  const [addingTo, setAddingTo] = useState<AgentType | null>(null);

  const gateOpen = settings.data?.allowSkipPermissions === true;
  const peers = peerOwnerOffered(version.data?.protocol, peerRemote(), PEER_SETTINGS_FEATURE);

  // A fresh account goes straight into the agent's login (SPEC §11); an
  // imported one may already carry credentials, so it only says so when it
  // does not — macOS keychain tokens are bound to the source path and do not
  // travel with a copy.
  const afterCreate = (account: Account, imported: boolean) => {
    if (imported) {
      if (!account.logged_in)
        toast.info('Imported without credentials — press Login to authenticate.');
      return;
    }
    login.start(account);
  };

  return (
    <div>
      <SectionTitle>Accounts</SectionTitle>
      {agents.data?.map((agent) => {
        const agentAccounts = accounts.data?.filter((a) => a.agent_type === agent.id) ?? [];
        // Older daemons omit `available`; absent means "cannot tell", so allow.
        const installed = agent.available !== false;
        const single = singleAccountCopy(agent, agentAccounts.length);
        return (
          <div key={agent.id} className="mb-5">
            <SettingRow
              label={agent.display_name}
              description={
                installed
                  ? (single.note ??
                    'Accounts are initialised in config dirs owned by this profile.')
                  : `No ${agent.binary ?? agent.id} on the daemon’s PATH. Install it or add its directory to the agent search path in Sessions.`
              }
              className="py-1"
            >
              {flagsSupported && (
                <Button size="sm" variant="ghost" onClick={() => setFlagScope({ agent })}>
                  <SlidersHorizontal /> Default flags
                </Button>
              )}
              <span className="text-2xs text-fg-muted">{agent.id}</span>
            </SettingRow>
            <div className="flex flex-col gap-1.5">
              {agentAccounts.map((account) => (
                <AccountRow
                  key={account.id}
                  account={account}
                  gateOpen={gateOpen && agent.capabilities.skip_permissions}
                  installed={installed}
                  peers={peers}
                  onEditFlags={flagsSupported ? () => setFlagScope({ agent, account }) : undefined}
                />
              ))}
              <div className="flex">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!installed || single.full}
                  onClick={() => setAddingTo(agent)}
                >
                  <Plus />
                  Add account
                </Button>
              </div>
            </div>
            {parity && profileId !== null && agentAccounts.length > 0 && (
              <ParityPanel profileId={profileId} agent={agent} />
            )}
          </div>
        );
      })}
      {login.state.phase !== 'idle' && (
        <LoginDialog flow={login.state} onClose={login.close} onExit={login.exited} />
      )}
      {flagScope && profileId && (
        <CommandFlagsDialog
          key={profileId}
          profile={profileId}
          scope={flagScope}
          onClose={() => setFlagScope(null)}
        />
      )}
      {addingTo !== null && profileId !== null && (
        <AddAccountDialog
          agent={addingTo}
          profileId={profileId}
          protocol={version.data?.protocol}
          onClose={() => setAddingTo(null)}
          onCreated={afterCreate}
        />
      )}
    </div>
  );
}
