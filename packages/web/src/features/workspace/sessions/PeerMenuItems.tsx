import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Link2, Link2Off, OctagonX } from 'lucide-react';
import type { Session } from '@puddle/shared';
import {
  useDaemonVersion,
  usePassiveProfileSettings,
  usePassiveSessionsSelect,
} from '../../../lib/queries/queries';
import { renderSessionTitle } from '../../../lib/session-display';
import { toastError } from '../../../lib/transport/errors';
import { useCurrentProfileId } from '../../profile/profile-store';
import { setSessionPeerControl, stopSessionPeers } from '../../peers/peer-api';
import { peerMenu, peerRemote } from '../../peers/peer-view';
import type { MenuKit } from './SessionActions';

const allSessions = (sessions: Session[]) => sessions;

/**
 * A chat's peer items in its session menu (peer agents X22, roadmap 3.15):
 * its own peer switch, "Stop chats this chat started (n)" and, for a terminal
 * view, the list of the chats it started. Mounted only while the menu is
 * open, from the session list and settings the window already holds, so a
 * closed menu costs nothing and opening one sends no request.
 */
export function PeerMenuItems({ kit, session }: { kit: MenuKit; session: Session }) {
  const { Item, Separator, Sub, SubTrigger, SubContent } = kit;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const profileId = useCurrentProfileId();
  // Settings and the session list as the window holds them: opening the menu
  // reads nothing, so it never grows after it opened.
  const settings = usePassiveProfileSettings(profileId ?? undefined).data;
  const protocol = useDaemonVersion().data?.protocol;
  const sessions = usePassiveSessionsSelect(allSessions).data ?? [];
  const [busy, setBusy] = useState(false);
  const menu = peerMenu({ session, sessions, settings, protocol, remote: peerRemote() });
  if (menu.peerSwitch === null && menu.stop === null && menu.children.length === 0) return null;

  const refresh = () => void qc.invalidateQueries({ queryKey: ['sessions'] });
  const send = (request: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    request()
      .then(refresh)
      .catch(toastError)
      .finally(() => setBusy(false));
  };
  const peerSwitch = menu.peerSwitch;
  return (
    <>
      <Separator />
      {peerSwitch !== null && (
        <Item
          data-peer-menu="switch"
          disabled={busy}
          onSelect={() => send(() => setSessionPeerControl(session.id, peerSwitch.next))}
        >
          {peerSwitch.next === false ? <Link2Off /> : <Link2 />} {peerSwitch.label}
        </Item>
      )}
      {menu.stop !== null && (
        <Item
          data-peer-menu="stop"
          disabled={busy}
          onSelect={() => send(() => stopSessionPeers(session.id))}
        >
          <OctagonX /> {menu.stop.label}
        </Item>
      )}
      {menu.children.length > 0 && (
        <Sub>
          <SubTrigger data-peer-menu="chats">
            <Link2 /> Chats this chat started
          </SubTrigger>
          <SubContent>
            {menu.children.map((child) => (
              <Item
                key={child.id}
                onSelect={() => void navigate(`/project/${child.project_id}/session/${child.id}`)}
              >
                {renderSessionTitle(child, settings?.tabTitleTemplate)}
                <span className="ml-auto pl-3 text-fg-muted">{child.status.replace('_', ' ')}</span>
              </Item>
            ))}
          </SubContent>
        </Sub>
      )}
    </>
  );
}
