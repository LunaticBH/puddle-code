import { useEffect } from 'react';
import { toast } from 'sonner';
import { desktopBridge } from '../../lib/desktop';
import { useHostOffersOwner } from '../windows/effects/host-offers';

const TOAST_ID = 'desktop-update';
let legacyOffered: string | null = null;

function showOffer(version: string) {
  toast(`Puddle ${version} is downloaded and ready.`, {
    id: TOAST_ID,
    duration: Infinity,
    closeButton: true,
    action: {
      label: 'Restart to update',
      onClick: () => {
        desktopBridge()?.installUpdate?.();
        // Sonner dismisses TOAST_ID after an action.
        toast.loading(`Restarting into Puddle ${version}…`, {
          id: `${TOAST_ID}-restarting`,
          duration: Infinity,
        });
      },
    },
  });
}

/** Only the elected renderer presents offers. The app process owns their cadence. */
export function UpdateToast() {
  const owner = useHostOffersOwner('desktopOffers');
  useEffect(() => {
    if (owner === false) toast.dismiss(TOAST_ID);
  }, [owner]);
  return owner ? <OwnedUpdateToast /> : null;
}

function OwnedUpdateToast() {
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge?.onUpdateReady) return;
    const { claimUpdateOffer, onUpdateReady, updateReady } = bridge;
    let active = true;

    if (!claimUpdateOffer) {
      // Older desktop shells only have a per-renderer offer.
      const offer = (version: string) => {
        if (!active || legacyOffered === version) return;
        legacyOffered = version;
        showOffer(version);
      };
      let receivedStage = false;
      const off = onUpdateReady((version) => {
        receivedStage = true;
        offer(version);
      });
      void updateReady?.()
        .then((version) => {
          if (!receivedStage && version) offer(version);
        })
        .catch(() => {});
      return () => {
        active = false;
        off();
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    let checkAgain = false;
    const check = () => {
      if (!active) return;
      if (pending) {
        checkAgain = true;
        return;
      }
      clearTimeout(timer);
      pending = true;
      void claimUpdateOffer()
        .then((offer) => {
          if (!active || !offer) return;
          if (offer.version) showOffer(offer.version);
          timer = setTimeout(check, offer.retryInMs);
        })
        .catch(() => {})
        .finally(() => {
          pending = false;
          if (checkAgain) {
            checkAgain = false;
            check();
          }
        });
    };
    const off = onUpdateReady(check);
    // Recheck after a sleep or a backgrounded renderer delays its timer.
    window.addEventListener('focus', check);
    check();
    return () => {
      active = false;
      clearTimeout(timer);
      off();
      window.removeEventListener('focus', check);
    };
  }, []);

  return null;
}
