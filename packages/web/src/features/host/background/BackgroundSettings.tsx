import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { toastError } from '../../../lib/transport/errors';
import { LandscapeWallpaper } from './LandscapeWallpaper';
import { BackgroundCrop } from './BackgroundCrop';
import { INITIAL_CROP, renderBackground } from './crop';
import {
  BACKGROUND_PATTERNS,
  useHostBackground,
  type Crop,
  type HostBackground,
} from './preferences';

export function BackgroundSettings() {
  const { background, ready, error, save } = useHostBackground();
  const [editing, setEditing] = useState<{ source: Blob; crop: Crop }>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function importImage(file?: File) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|avif|gif|bmp)$/.test(file.type) || file.size > 20 * 1024 * 1024) {
      toastError(new Error('Choose a supported image under 20 MB.'));
      return;
    }
    setBusy(true);
    try {
      const source = await renderBackground(file, INITIAL_CROP);
      setEditing({ source, crop: INITIAL_CROP });
    } catch {
      toastError(new Error('This image could not be opened.'));
    } finally {
      setBusy(false);
    }
  }

  async function choose(next: HostBackground) {
    setBusy(true);
    try {
      await save(next);
    } catch (failure) {
      toastError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="host-background-settings group py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm text-fg [&::-webkit-details-marker]:hidden">
        Background
        <span className="flex items-center gap-2 text-fg-muted">
          {background.pattern === 'image'
            ? 'Custom image'
            : BACKGROUND_PATTERNS.find(([id]) => id === background.pattern)?.[1]}
          <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
        </span>
      </summary>
      {error ? (
        <p role="alert" className="mt-3 text-xs text-danger">
          Could not open background settings.
        </p>
      ) : (
        <>
          <div
            className="my-3 grid grid-cols-2 gap-2 sm:grid-cols-3"
            role="group"
            aria-label="Background patterns"
          >
            {BACKGROUND_PATTERNS.map(([pattern, name]) => (
              <button
                type="button"
                key={pattern}
                aria-pressed={background.pattern === pattern}
                disabled={!ready || busy}
                onClick={() => void choose({ ...background, pattern })}
                className="grid gap-1 rounded-md p-1.5 text-left text-xs hover:bg-elevated aria-pressed:bg-surface aria-pressed:text-accent"
              >
                <span
                  className="host-background-sample h-12 rounded-sm"
                  data-host-background={pattern}
                >
                  <LandscapeWallpaper pattern={pattern} />
                </span>
                {name}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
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
            <Button
              size="sm"
              variant="secondary"
              disabled={!ready || busy}
              onClick={() => input.current?.click()}
            >
              Upload image
            </Button>
            {background.image && background.pattern !== 'image' && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void choose({ ...background, pattern: 'image' })}
              >
                Use uploaded image
              </Button>
            )}
            {background.image && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (background.image)
                    setEditing({ source: background.image.source, crop: background.image.crop });
                }}
              >
                Edit image crop
              </Button>
            )}
          </div>
        </>
      )}
      {editing && (
        <BackgroundCrop
          source={editing.source}
          initialCrop={editing.crop}
          onCancel={() => setEditing(undefined)}
          onSave={async (image) => {
            await save({ pattern: 'image', image });
            setEditing(undefined);
          }}
        />
      )}
    </details>
  );
}
