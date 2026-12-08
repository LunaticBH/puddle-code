import { Button } from '../../components/ui/button';
import { SectionTitle, SettingRow } from '../settings/parts';
import { shutdownDescription } from './copy';
import { openShutdown } from './dialog-store';
import { useFrontendStatus, useShutdownOffered } from './queries';

/** Settings, Host: the final block. Shown only where Shut down is offered (2.2). */
export function ShutdownSetting() {
  const offered = useShutdownOffered();
  const daemonStop = useFrontendStatus().data?.daemon_stop;
  if (!offered) return null;
  return (
    <div className="mt-6" data-shutdown-setting>
      <SectionTitle>Shut down</SectionTitle>
      <SettingRow label="Shut down Puddle" description={shutdownDescription(daemonStop)}>
        <Button size="sm" variant="secondary" onClick={openShutdown}>
          Shut down…
        </Button>
      </SettingRow>
    </div>
  );
}
