// Append new wallpapers within their group.
export const BACKGROUND_GROUPS = {
  Abstract: [
    ['wash', 'Soft wash'],
    ['horizon', 'Aurora'],
    ['diagonal', 'Prism'],
    ['halo', 'Orbit'],
    ['corners', 'Paper fan'],
    ['waves', 'Silk ribbon'],
  ],
  Places: [
    ['hong-kong', 'Victoria Harbour'],
    ['vaughan-library', 'Vaughan Library'],
    ['club-room', 'Club Room'],
    ['san-francisco', 'Bay Bridge'],
    ['half-moon-bay', 'Half Moon Bay'],
    ['alpamayo', 'Southwest Face'],
    ['zhangjiajie', 'Zhangjiajie'],
    ['trail-camp', 'Trail Camp'],
  ],
  Life: [
    ['man-o-war', "Man O' War"],
    ['alpine-marmot', 'Alpine Marmot'],
    ['capra-ibex', 'Capra Ibex'],
  ],
} as const;

export const BACKGROUND_PATTERNS = Object.values(BACKGROUND_GROUPS).flat();

export type BackgroundPattern = (typeof BACKGROUND_PATTERNS)[number][0];
export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface BackgroundImage {
  source: Blob;
  cropped: Blob;
  crop: Crop;
}

export interface SavedImage extends BackgroundImage {
  id: string;
  name: string;
}
export interface BackgroundLibrary {
  pattern: BackgroundPattern | 'image';
  selectedId?: string;
  images: SavedImage[];
}

export const DEFAULT_LIBRARY: BackgroundLibrary = { pattern: 'wash', images: [] };

type StoredBackground = Partial<BackgroundLibrary> & { image?: BackgroundImage };

function readLibrary(stored?: StoredBackground): BackgroundLibrary {
  if (!stored) return DEFAULT_LIBRARY;
  const legacy = stored.image && { ...stored.image, id: 'original-upload', name: 'Uploaded image' };
  const images = stored.images ?? (legacy ? [legacy] : []);
  const selectedId = stored.selectedId ?? legacy?.id;
  if (stored.pattern === 'image' && images.some((image) => image.id === selectedId))
    return { pattern: 'image', selectedId, images };
  const pattern = BACKGROUND_PATTERNS.find(([id]) => id === stored.pattern)?.[0] ?? 'wash';
  return { pattern, images };
}

// Read and modify the latest collection in one transaction so two windows can both add an image.
export async function accessBackground(
  key: string,
  update?: (current: BackgroundLibrary) => BackgroundLibrary,
): Promise<BackgroundLibrary> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('puddle-host-appearance', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('backgrounds');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('backgrounds', update ? 'readwrite' : 'readonly');
      const store = tx.objectStore('backgrounds');
      const request = store.get(key);
      let result: BackgroundLibrary;
      request.onsuccess = () => {
        try {
          result = readLibrary(request.result);
          if (update) {
            result = update(result);
            store.put(result, key);
          }
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Could not access the wallpaper library.'));
    });
  } finally {
    db.close();
  }
}
