import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useHostInfo } from '../../../lib/queries/queries';
import { browserScope } from '../../../lib/transport/browser-transport';
import { useCurrentProfileId } from '../../profile/profile-store';

// Picker order is stable. Append new wallpapers in the order they are added.
export const BACKGROUND_PATTERNS = [
  ['wash', 'Soft wash'],
  ['horizon', 'Aurora'],
  ['diagonal', 'Prism'],
  ['halo', 'Orbit'],
  ['corners', 'Paper fan'],
  ['waves', 'Silk ribbon'],
  ['hong-kong', 'Victoria Harbour'],
  ['vaughan-library', 'Vaughan Library'],
  ['club-room', 'Club Room'],
  ['san-francisco', 'Bay Bridge'],
  ['half-moon-bay', 'Half Moon Bay'],
  ['alpamayo', 'Southwest Face'],
  ['zhangjiajie', 'Zhangjiajie'],
  ['trail-camp', 'Trail Camp'],
] as const;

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
export interface HostBackground {
  pattern: BackgroundPattern | 'image';
  image?: BackgroundImage;
}

const DEFAULT_BACKGROUND: HostBackground = { pattern: 'wash' };

async function accessBackground(
  key: string,
  value?: HostBackground,
): Promise<HostBackground | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('puddle-host-appearance', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('backgrounds');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('backgrounds', value ? 'readwrite' : 'readonly');
      const store = tx.objectStore('backgrounds');
      const request = value ? store.put(value, key) : store.get(key);
      tx.oncomplete = () => resolve(request.result as HostBackground | undefined);
      tx.onabort = () => reject(tx.error ?? new Error('Could not save the background.'));
    });
  } finally {
    db.close();
  }
}

export function useHostBackground(enabled = true) {
  const host = useHostInfo(enabled);
  const profile = useCurrentProfileId();
  const key =
    enabled && host.data?.hostname && profile
      ? browserScope(JSON.stringify([host.data.hostname, profile]))
      : null;
  const client = useQueryClient();
  const queryKey = ['host-background', key] as const;
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const stored = await accessBackground(key!);
      if (!stored) return DEFAULT_BACKGROUND;
      if (stored.pattern === 'image' || BACKGROUND_PATTERNS.some(([id]) => id === stored.pattern))
        return stored;
      return { ...stored, pattern: DEFAULT_BACKGROUND.pattern };
    },
    enabled: key !== null,
    staleTime: Infinity,
  });
  return {
    background: query.data ?? DEFAULT_BACKGROUND,
    ready: key !== null && query.isSuccess,
    error: query.isError,
    async save(background: HostBackground) {
      if (!key) return;
      await accessBackground(key, background);
      client.setQueryData(queryKey, background);
    },
  };
}

export function useBackgroundUrl(blob?: Blob): string | undefined {
  const [current, setCurrent] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) {
      setCurrent(undefined);
      return;
    }
    const url = URL.createObjectURL(blob);
    setCurrent({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return current?.blob === blob ? current?.url : undefined;
}
