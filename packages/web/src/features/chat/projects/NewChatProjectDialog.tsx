import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ProjectColour } from '@puddle/shared';
import { ColourPicker } from '../../../components/colour-picker';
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
  appearanceColourClass,
  appearanceColourStyle,
} from '../../../lib/appearance/appearance-colours';
import { ABBREV_MAX, deriveAbbrev, normaliseAbbrev } from '../../../lib/project-abbrev';
import {
  useCreateChatProject,
  useDaemonVersion,
  useProfileSettings,
} from '../../../lib/queries/queries';
import { customProjectColourSupported } from '../../../lib/transport/protocol-support';
import { chatProjectRequest, chatProjectsRoot } from './chat-projects';

/**
 * "New chat project" (chat-mode C32): Puddle makes a fresh folder for
 * conversations under the profile's chat folder and registers it (fork 65). The
 * folder field shows the folder the host will really use, never an empty field
 * that stands for a default. Editing it names an existing parent folder.
 */
export function NewChatProjectDialog({
  profileId,
  open,
  onOpenChange,
}: {
  profileId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const settings = useProfileSettings(profileId);
  const protocol = useDaemonVersion().data?.protocol;
  const create = useCreateChatProject();
  const navigate = useNavigate();
  const configuredRoot = chatProjectsRoot(settings.data);

  const [name, setName] = useState('');
  const [root, setRoot] = useState<string | null>(null);
  const [abbrev, setAbbrev] = useState('');
  const [abbrevTouched, setAbbrevTouched] = useState(false);
  const [colour, setColour] = useState<ProjectColour | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A fresh form on every open. The folder follows the profile's setting until
  // it is edited, so a late settings read fills it with the real root.
  useEffect(() => {
    if (!open) return;
    setName('');
    setRoot(null);
    setAbbrev('');
    setAbbrevTouched(false);
    setColour(null);
    setError(null);
  }, [open]);

  const folder = root ?? configuredRoot;
  const ready = name.trim() !== '' && folder.trim() !== '' && settings.data !== undefined;

  const submit = () => {
    setError(null);
    create.mutate(
      chatProjectRequest({
        profileId,
        name,
        root: folder,
        configuredRoot,
        abbrev: normaliseAbbrev(abbrev),
        colour,
      }),
      {
        onSuccess: (project) => {
          onOpenChange(false);
          void navigate(`/project/${project.id}`);
        },
        // The host's own fixed wording. Nothing is retried.
        onError: (e) => setError(e.message),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-chat-project-dialog="">
        <DialogHeader>
          <DialogTitle>New chat project</DialogTitle>
          <DialogDescription>
            A new folder for conversations. Every chat in it shares the folder, its instructions and
            its files.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !create.isPending) submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="chat-project-name">Name</Label>
            <Input
              id="chat-project-name"
              placeholder="e.g. Trip planning"
              value={name}
              maxLength={100}
              className={appearanceColourClass(colour)}
              style={appearanceColourStyle(colour)}
              onChange={(e) => {
                setName(e.target.value);
                if (!abbrevTouched) setAbbrev(deriveAbbrev(e.target.value));
              }}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="chat-project-root">Folder</Label>
            <Input
              id="chat-project-root"
              value={folder}
              disabled={settings.data === undefined}
              onChange={(e) => setRoot(e.target.value)}
              spellCheck={false}
            />
            <p className="text-2xs text-fg-muted">
              The project gets its own folder inside this one, named after it.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="chat-project-abbrev">Abbreviation</Label>
            <Input
              id="chat-project-abbrev"
              placeholder={name.trim() ? deriveAbbrev(name) : 'ABBRV'}
              maxLength={ABBREV_MAX}
              value={abbrev}
              onChange={(e) => {
                setAbbrev(normaliseAbbrev(e.target.value));
                setAbbrevTouched(true);
              }}
              className="w-24 uppercase"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-fg-secondary">Colour</span>
            <ColourPicker
              value={colour}
              onChange={setColour}
              onCustomChange={customProjectColourSupported(protocol) ? setColour : undefined}
              label="Project colour"
            />
          </div>
          {error && <p className="text-xs text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || create.isPending}>
              Create chat project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
