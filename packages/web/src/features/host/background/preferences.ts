import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useHostInfo } from '../../../lib/queries/queries';
import { browserScope } from '../../../lib/transport/browser-transport';
import { useCurrentProfileId } from '../../profile/profile-store';
import { accessBackground, DEFAULT_LIBRARY, type BackgroundLibrary } from './background-library';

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
    queryFn: () => accessBackground(key!),
    enabled: key !== null,
    staleTime: Infinity,
  });
  const library = query.data ?? DEFAULT_LIBRARY;
  const image = library.images.find((item) => item.id === library.selectedId);
  return {
    background: { pattern: library.pattern, image },
    images: library.images,
    ready: key !== null && query.isSuccess,
    error: query.isError,
    async save(update: (current: BackgroundLibrary) => BackgroundLibrary) {
      if (!key) throw new Error('Host appearance is unavailable.');
      client.setQueryData(queryKey, await accessBackground(key, update));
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
