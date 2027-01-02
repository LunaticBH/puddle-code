import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toastError } from '../../../lib/transport/errors';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import type { Profile, ProfileHistoryCounts } from '@puddle/shared';
import {
  useAccounts,
  forgetDeletedProfile,
  useDaemonVersion,
  useDeleteProfile,
  usePatchProfile,
  usePatchProfileSettings,
  useProfileSettings,
  useProfiles,
} from '../../../lib/queries/queries';
import { closeSettings } from '../../../lib/navigation/hash-route';
import { profileStore, useCurrentProfileId } from '../../profile/profile-store';
import { SectionTitle, SettingRow } from '../parts';
import { ProfileAppearance } from './profile-appearance';
import { deletionHistory, historyLine, LEFTOVER_LINE } from './profile-deletion';

const NONE = '__none__';

export function ProfileSection() {
  const profileId = useCurrentProfileId();
  const profiles = useProfiles();
  const qc = useQueryClient();
  // The deleted profile, kept while the dialog says files were left (X3).
  const [leftover, setLeftover] = useState<Profile | null>(null);
  const profile = leftover ?? profiles.data?.find((p) => p.id === profileId);
  const accounts = useAccounts(profileId ?? undefined);
  const settings = useProfileSettings(profileId ?? undefined);
  const patchProfile = usePatchProfile();
  const patchSettings = usePatchProfileSettings(profileId ?? '');
  const deleteProfile = useDeleteProfile();
  // Read when the host answers a deletion: an unmounted section cannot show
  // the files-left state, so the hook forgets the profile at once (X3 review).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const version = useDaemonVersion();

  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [typedName, setTypedName] = useState('');
  // Set once the host refused with the profile's conversation counts (fork 87).
  const [history, setHistory] = useState<ProfileHistoryCounts | null>(null);
  const closeDelete = () => {
    setConfirmingDelete(false);
    setTypedName('');
    setHistory(null);
  };
  const leaveDeletedProfile = () => {
    closeSettings();
    profileStore.set(null); // back to the picker
  };
  const finishLeftover = () => {
    setLeftover(null);
    closeDelete();
    forgetDeletedProfile(qc);
    leaveDeletedProfile();
  };
  useEffect(() => {
    if (profile) {
      setName(profile.name);
      setPrefix(profile.branch_prefix);
    }
  }, [profile]);

  if (!profile) return null;
  const defaultAccount = settings.data?.['default_account_id'];

  return (
    <div>
      <SectionTitle>Profile</SectionTitle>
      <SettingRow
        label="Name"
        description="Letters, digits, dot, underscore and hyphen."
        htmlFor="profile-name"
      >
        <Input
          id="profile-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-44"
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={name === profile.name || name.trim() === '' || patchProfile.isPending}
          onClick={() =>
            patchProfile.mutate({ id: profile.id, name }, { onError: (e) => toastError(e) })
          }
        >
          Save
        </Button>
      </SettingRow>
      <SettingRow
        label="Branch prefix"
        description="Session branches become <prefix><slug(title)>."
        htmlFor="branch-prefix"
      >
        {/* Empty saves as literally no prefix — the placeholder must say so,
            not advertise a default that would not be applied. */}
        <Input
          id="branch-prefix"
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          placeholder="no prefix"
          className="w-44"
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={prefix === profile.branch_prefix || patchProfile.isPending}
          onClick={() =>
            patchProfile.mutate(
              { id: profile.id, branch_prefix: prefix },
              { onError: (e) => toastError(e) },
            )
          }
        >
          Save
        </Button>
      </SettingRow>
      <ProfileAppearance profile={profile} />
      <SettingRow label="Default account" description="Preselected in the new-session modal.">
        <Select
          value={typeof defaultAccount === 'number' ? String(defaultAccount) : NONE}
          onValueChange={(value) =>
            patchSettings.mutate(
              { default_account_id: value === NONE ? null : Number(value) },
              { onError: (e) => toastError(e) },
            )
          }
        >
          <SelectTrigger className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>First available</SelectItem>
            {accounts.data?.map((account) => (
              <SelectItem key={account.id} value={String(account.id)}>
                <span>
                  {account.agent_type}/{account.label}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow
        label="Delete profile"
        description="Non-archived sessions block deletion."
        className="mt-4"
      >
        <Button variant="danger" size="sm" onClick={() => setConfirmingDelete(true)}>
          Delete…
        </Button>
      </SettingRow>

      <Dialog
        open={confirmingDelete}
        onOpenChange={(open) => {
          // A pending deletion keeps its dialog: the reply decides what it shows.
          if (open || deleteProfile.isPending) return;
          if (leftover) finishLeftover();
          else closeDelete();
        }}
      >
        <DialogContent>
          {leftover ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  Profile <span className="text-fg">{leftover.name}</span> deleted
                </DialogTitle>
                <DialogDescription data-leftover-line>{LEFTOVER_LINE}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="secondary" onClick={finishLeftover} autoFocus>
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>
                  Delete profile <span className="text-fg">{profile.name}</span>?
                </DialogTitle>
                <DialogDescription>
                  Everything this profile owns goes with it: projects, workspace layouts, accounts
                  and their credential directories, and archived session history. Branches,
                  repositories, and terminal logs on disk are untouched. This cannot be undone.
                </DialogDescription>
              </DialogHeader>
              {history && (
                <p data-history-line className="text-sm text-fg">
                  {historyLine(history)}
                </p>
              )}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="delete-confirm-name">
                  Type <span className="text-fg">{profile.name}</span> to confirm
                </Label>
                <Input
                  id="delete-confirm-name"
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  autoFocus
                />
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={closeDelete} disabled={deleteProfile.isPending}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={typedName !== profile.name || deleteProfile.isPending}
                  onClick={() =>
                    deleteProfile.mutate(
                      {
                        id: profile.id,
                        history: history !== null,
                        showsLeftover: () => mounted.current,
                      },
                      {
                        onSuccess: (result) => {
                          if (result.deleted && result.filesLeft) {
                            // The profile is gone, but the same dialog says what stayed.
                            setLeftover(profile);
                            return;
                          }
                          if (result.deleted) {
                            leaveDeletedProfile();
                            return;
                          }
                          // The host named the profile's conversations: the same dialog
                          // says so, and its confirmation deletes them too.
                          const counts = history
                            ? null
                            : deletionHistory(result.refusal, version.data?.protocol);
                          if (counts) {
                            setHistory(counts);
                            return;
                          }
                          closeDelete();
                          toastError(result.refusal);
                        },
                        onError: () => closeDelete(),
                      },
                    )
                  }
                >
                  {history ? 'Delete profile and history' : 'Delete profile'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
