import type { Crop } from './background-library';

export const INITIAL_CROP: Crop = { x: 0, y: 0, width: 1, height: 1 };
const MIN_SIZE = 0.08;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Both crop axes are fractions of the source, so their ratio is viewport aspect / image aspect. */
export function fitCrop(crop: Crop, ratio: number): Crop {
  if (Math.abs(crop.width / crop.height / ratio - 1) < 1e-8) return crop;
  const width = Math.min(crop.width, crop.height * ratio);
  const height = width / ratio;
  return {
    x: crop.x + (crop.width - width) / 2,
    y: crop.y + (crop.height - height) / 2,
    width,
    height,
  };
}

export function adjustCrop(crop: Crop, dx: number, dy: number, resize: boolean): Crop {
  if (resize) {
    const horizontal = dx / crop.width;
    const vertical = dy / crop.height;
    const delta = Math.abs(horizontal) > Math.abs(vertical) ? horizontal : vertical;
    const limit = Math.min((1 - crop.x) / crop.width, (1 - crop.y) / crop.height);
    const scale = clamp(
      1 + delta,
      Math.min(limit, MIN_SIZE / Math.max(crop.width, crop.height)),
      limit,
    );
    return {
      ...crop,
      width: crop.width * scale,
      height: crop.height * scale,
    };
  }
  return {
    ...crop,
    x: clamp(crop.x + dx, 0, 1 - crop.width),
    y: clamp(crop.y + dy, 0, 1 - crop.height),
  };
}

export async function renderBackground(source: Blob, crop: Crop): Promise<Blob> {
  const bitmap = await createImageBitmap(source);
  try {
    const x = crop.x * bitmap.width;
    const y = crop.y * bitmap.height;
    const width = crop.width * bitmap.width;
    const height = crop.height * bitmap.height;
    const scale = Math.min(1, 1920 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image editing is unavailable.');
    context.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error('Could not prepare the background image.')),
        'image/webp',
        0.9,
      );
    });
  } finally {
    bitmap.close();
  }
}
