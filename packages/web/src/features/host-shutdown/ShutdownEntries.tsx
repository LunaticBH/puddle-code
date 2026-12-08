import { Button } from '../../components/ui/button';
import { SectionTitle, SettingRow } from '../settings/parts';
import { openShutdown } from './dialog-store';
import { useShutdownOffered } from './queries';

/** Settings, Host: the final block. Shown only where Shut down is offered (2.2). */
export function ShutdownSetting() {
  const offered = useShutdownOffered();
  if (!offered) return null;
  return (
    <div className="mt-6" data-shutdown-setting>
      <SectionTitle>Shut down</SectionTitle>
      <SettingRow
        label="Shut down Puddle"
        description="Stops every session, the daemon and remote access on this host."
      >
        <Button size="sm" variant="secondary" onClick={openShutdown}>
          Shut down…
        </Button>
      </SettingRow>
    </div>
  );
}
