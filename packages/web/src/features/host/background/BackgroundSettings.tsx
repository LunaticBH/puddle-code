import { useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Crop as CropIcon, ImagePlus, Trash2 } from 'lucide-react';
import { toastError } from '../../../lib/transport/errors';
import { LandscapeWallpaper } from './LandscapeWallpaper';
import { BackgroundCrop } from './BackgroundCrop';
import { WallpaperGroup } from './WallpaperGroup';
import { INITIAL_CROP, renderBackground } from './crop';
import {
  BACKGROUND_GROUPS,
  BACKGROUND_PATTERNS,
  type BackgroundLibrary,
  type Crop,
  type SavedImage,
} from './background-library';
import { useBackgroundUrl, useHostBackground } from './preferences';
// Fork: each scene comes after the dialogue's first frame, one per frame.
import { AfterFirstFrame } from '../../../lib/hooks/fork-after-first-frame';

function WallpaperTile({
  name,
  showCaption = true,
  selected,
  disabled,
  onClick,
  children,
}: {
  name: string;
  showCaption?: boolean;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      title={name}
      className="wallpaper-tile hover:bg-elevated aria-pressed:text-accent"
    >
      <span className="relative block">
        {children}
        {selected && (
          <span className="wallpaper-selection">
            <Check aria-hidden="true" className="size-3" strokeWidth={3} />
          </span>
        )}
      </span>
      <span className={showCaption ? 'block truncate' : 'sr-only'}>{name}</span>
    </button>
  );
}

function CustomTile({
  image,
  selected,
  disabled,
  onChoose,
  onEdit,
  onRemove,
}: {
  image: SavedImage;
  selected: boolean;
  disabled: boolean;
  onChoose: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const url = useBackgroundUrl(image.cropped);
  return (
    <div className="wallpaper-upload relative min-w-0">
      <WallpaperTile
        name={image.name}
        showCaption={false}
        selected={selected}
        disabled={disabled}
        onClick={onChoose}
      >
        <img className="wallpaper-thumbnail object-cover" src={url} alt="" />
      </WallpaperTile>
      <div className="wallpaper-upload-actions">
        <button
          type="button"
          aria-label={`Edit crop for ${image.name}`}
          title="Edit image crop"
          onClick={onEdit}
          disabled={disabled}
        >
          <CropIcon aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={`Remove ${image.name}`}
          title="Remove image"
          onClick={onRemove}
          disabled={disabled}
        >
          <Trash2 aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function BackgroundSettings() {
  const { background, images, ready, error, save } = useHostBackground();
  const [editing, setEditing] = useState<{ id?: string; name: string; source: Blob; crop: Crop }>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const disabled = !ready || busy;

  async function importImage(file?: File) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|avif|gif|bmp)$/.test(file.type) || file.size > 20 * 1024 * 1024) {
      toastError(new Error('Choose a supported image under 20 MB.'));
      return;
    }
    setBusy(true);
    try {
      const source = await renderBackground(file, INITIAL_CROP);
      setEditing({ name: file.name, source, crop: INITIAL_CROP });
    } catch {
      toastError(new Error('This image could not be opened.'));
    } finally {
      setBusy(false);
    }
  }

  async function change(update: (current: BackgroundLibrary) => BackgroundLibrary) {
    setBusy(true);
    try {
      await save(update);
    } catch (failure) {
      toastError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details open className="host-background-settings group min-w-0 py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm text-fg [&::-webkit-details-marker]:hidden">
        Background
        <span className="flex min-w-0 items-center gap-2 text-fg-muted">
          <span className="truncate">
            {background.image?.name ??
              BACKGROUND_PATTERNS.find(([id]) => id === background.pattern)?.[1]}
          </span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
        </span>
      </summary>
      {error ? (
        <p role="alert" className="mt-3 text-xs text-danger">
          Could not open background settings.
        </p>
      ) : (
        // Fork: the patterns lie below the dialogue's fold, so the browser skips their style
        // and layout until they come near view. The fallback height is the block's own.
        <div
          className="mt-4 grid min-w-0 gap-4 [contain-intrinsic-block-size:auto_37.9rem] [content-visibility:auto]"
          role="group"
          aria-label="Background patterns"
        >
          {Object.entries(BACKGROUND_GROUPS).map(([name, patterns]) => (
            <WallpaperGroup key={name} name={name} count={patterns.length}>
              {patterns.map(([pattern, label]) => (
                <WallpaperTile
                  key={pattern}
                  name={label}
                  selected={background.pattern === pattern}
                  disabled={disabled}
                  onClick={() => void change((current) => ({ pattern, images: current.images }))}
                >
                  <span
                    className="host-background-sample wallpaper-thumbnail"
                    data-host-background={pattern}
                  >
                    <AfterFirstFrame>
                      <LandscapeWallpaper pattern={pattern} />
                    </AfterFirstFrame>
                  </span>
                </WallpaperTile>
              ))}
            </WallpaperGroup>
          ))}
          <WallpaperGroup name="Custom" count={images.length}>
            <button
              type="button"
              className="wallpaper-tile hover:bg-elevated"
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              <span className="wallpaper-thumbnail wallpaper-add-image place-items-center bg-elevated text-fg-muted">
                <ImagePlus aria-hidden="true" className="size-6" />
              </span>
              Add image
            </button>
            {images.map((image) => (
              <CustomTile
                key={image.id}
                image={image}
                selected={background.image?.id === image.id}
                disabled={disabled}
                onChoose={() =>
                  void change((current) => {
                    if (!current.images.some((item) => item.id === image.id))
                      throw new Error('This image has been removed.');
                    return { ...current, pattern: 'image', selectedId: image.id };
                  })
                }
                onEdit={() => setEditing(image)}
                onRemove={() =>
                  void change((current) => {
                    const remaining = current.images.filter((item) => item.id !== image.id);
                    return current.selectedId === image.id
                      ? { pattern: 'wash', images: remaining }
                      : { ...current, images: remaining };
                  })
                }
              />
            ))}
          </WallpaperGroup>
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/avif,image/gif,image/bmp"
            aria-label="Background image file"
            hidden
            onChange={(event) => {
              void importImage(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </div>
      )}
      {editing && (
        <BackgroundCrop
          source={editing.source}
          initialCrop={editing.crop}
          onCancel={() => setEditing(undefined)}
          onSave={async (crop) => {
            const image = { ...crop, id: editing.id ?? crypto.randomUUID(), name: editing.name };
            await save((current) => {
              if (editing.id && !current.images.some((item) => item.id === editing.id))
                throw new Error('This image has been removed.');
              const images = editing.id
                ? current.images.map((item) => (item.id === editing.id ? image : item))
                : [...current.images, image];
              return { pattern: 'image', selectedId: image.id, images };
            });
            setEditing(undefined);
          }}
        />
      )}
    </details>
  );
}
