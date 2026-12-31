import { useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { adjustCrop, fitCrop, INITIAL_CROP, renderBackground } from './crop';
import { useBackgroundUrl } from './preferences';
import type { BackgroundImage, Crop } from './background-library';

export function BackgroundCrop({
  source,
  initialCrop,
  onCancel,
  onSave,
}: {
  source: Blob;
  initialCrop: Crop;
  onCancel: () => void;
  onSave: (image: BackgroundImage) => Promise<void>;
}) {
  const url = useBackgroundUrl(source);
  const [selection, setSelection] = useState(initialCrop);
  const [imageAspect, setImageAspect] = useState(0);
  const [workspaceAspect, setWorkspaceAspect] = useState(0);
  const ratio = workspaceAspect / imageAspect;
  const crop = imageAspect && workspaceAspect ? fitCrop(selection, ratio) : null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const image = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; crop: Crop; width: number; height: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const workspace = document.querySelector('[data-workspace-chrome]') ?? document.documentElement;
    const measure = () => {
      const { width, height } = workspace.getBoundingClientRect();
      if (width && height) setWorkspaceAspect(width / height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  const controls = (resize: boolean) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (event.button !== 0 || !crop) return;
      const bounds = image.current?.getBoundingClientRect();
      if (!bounds?.width || !bounds.height) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        x: event.clientX,
        y: event.clientY,
        crop,
        width: bounds.width,
        height: bounds.height,
      };
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const start = drag.current;
      if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      setSelection(
        adjustCrop(
          fitCrop(start.crop, ratio),
          (event.clientX - start.x) / start.width,
          (event.clientY - start.y) / start.height,
          resize,
        ),
      );
    },
    onLostPointerCapture() {
      drag.current = null;
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      const step = event.shiftKey ? 0.05 : 0.01;
      const x = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
      const y = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      if (x || y) {
        event.preventDefault();
        setSelection((current) => adjustCrop(fitCrop(current, ratio), x, y, resize));
      }
    },
  });

  async function apply() {
    if (!crop) return;
    setSaving(true);
    setError('');
    try {
      await onSave({ source, crop, cropped: await renderBackground(source, crop) });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the image.');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Crop background image</DialogTitle>
          <DialogDescription>
            The crop matches your workspace. Drag the box to move it or its corner to resize. Use
            the arrow keys on either control.
          </DialogDescription>
        </DialogHeader>
        {url && (
          <div className="min-w-0 overflow-auto">
            <div className="relative mx-auto w-fit overflow-hidden rounded-md">
              <img
                ref={image}
                src={url}
                alt="Background preview"
                className="block max-h-[50vh] max-w-full"
                onLoad={({ currentTarget }) =>
                  setImageAspect(currentTarget.naturalWidth / currentTarget.naturalHeight)
                }
                draggable={false}
              />
              {crop && (
                <div
                  className="host-crop-selection absolute"
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.width * 100}%`,
                    height: `${crop.height * 100}%`,
                  }}
                >
                  <button
                    type="button"
                    aria-label="Move crop area"
                    className="absolute inset-0 cursor-move touch-none"
                    {...controls(false)}
                  />
                  <button
                    type="button"
                    aria-label="Resize crop area"
                    className="absolute right-0 bottom-0 size-6 cursor-nwse-resize touch-none rounded-tl-md bg-[var(--host-paper)]"
                    {...controls(true)}
                  />
                </div>
              )}
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setSelection(INITIAL_CROP)} disabled={saving}>
            Reset crop
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void apply()} disabled={!crop || saving}>
            Use background
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
