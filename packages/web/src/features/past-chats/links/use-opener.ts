import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { historyResolveResponseSchema } from '@puddle/shared';
import { api } from '../../../lib/transport/api';
import { currentProfileId } from '../../profile/profile-store';
import { PastChatLinkOpener } from './opener-core';

/**
 * One `PastChatLinkOpener` for the calling component's life (memory and
 * history M10c). Everything it reads, it reads when called, so nothing here
 * subscribes to the location. `home` is the route of the view that holds the
 * links, or null. The link itself is never logged.
 */
export function usePastChatLinkOpener(home: () => string | null): PastChatLinkOpener {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const homeRef = useRef(home);
  homeRef.current = home;
  const [opener] = useState(
    () =>
      new PastChatLinkOpener({
        profile: currentProfileId,
        locationKey: () => {
          const state: unknown = window.history.state;
          if (typeof state !== 'object' || state === null || !('key' in state)) return null;
          return typeof state.key === 'string' ? state.key : null;
        },
        pathname: () => window.location.pathname,
        home: () => homeRef.current(),
        resolve: async (profile, link, signal) =>
          historyResolveResponseSchema.parse(
            await api(
              'GET',
              `/api/profiles/${encodeURIComponent(profile)}/history/resolve?link=${encodeURIComponent(link)}`,
              undefined,
              signal,
            ),
          ),
        navigate: (path, state) => {
          void navigateRef.current(path, state === undefined ? undefined : { state });
        },
      }),
  );
  useEffect(() => () => opener.dispose(), [opener]);
  return opener;
}
