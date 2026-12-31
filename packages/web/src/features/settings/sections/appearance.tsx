import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { BackgroundSettings } from '../../host/background/BackgroundSettings';
import { HostAppearance } from './host-appearance';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { Switch } from '../../../components/ui/switch';
import {
  agentSessionViewOf,
  DEFAULT_CLIENT_SETTINGS,
  isSidebarPosition,
  isSidebarAlignment,
  normaliseAgentSessionView,
  SIDEBAR_ALIGNMENTS,
  SIDEBAR_POSITIONS,
  updateClientSettings,
  useClientSettings,
} from '../../../lib/settings/client-settings';
import { CURSOR_PACKAGES, type CursorPackageId } from '../../../lib/appearance/cursor-packages';
import { APPEARANCE_PRESETS, isAppearancePreset } from '../../../lib/appearance/presets';
import { applyTheme, storedPreference, type ThemePreference } from '../../../lib/appearance/theme';
import { SectionTitle, SettingRow } from '../parts';
import { FontSettings } from './font-settings';
import {
  desktopProjectLayoutMode,
  requestDesktopProjectLayoutMode,
} from '../../windows/use-desktop-state';

export function AppearanceSection() {
  const settings = useClientSettings();
  const [themePref, setThemePref] = useState<ThemePreference>(storedPreference());

  function restoreDefaults() {
    const defaults = DEFAULT_CLIENT_SETTINGS;
    setThemePref('system');
    applyTheme('system');
    requestDesktopProjectLayoutMode(defaults.projectBasedLayout);
    updateClientSettings({
      appearancePreset: defaults.appearancePreset,
      uiFont: defaults.uiFont,
      uiFontSize: defaults.uiFontSize,
      terminalFont: defaults.terminalFont,
      terminalFontSize: defaults.terminalFontSize,
      editorFont: defaults.editorFont,
      editorFontSize: defaults.editorFontSize,
      cursorPackage: defaults.cursorPackage,
      density: defaults.density,
      sidebarPosition: 'left',
      sidebarAlignment: defaults.sidebarAlignment,
      sessionStatusBar: defaults.sessionStatusBar,
      sessionStatusBarPosition: defaults.sessionStatusBarPosition,
      projectBasedLayout: defaults.projectBasedLayout,
      showAllProjectSessions: defaults.showAllProjectSessions,
      translucentPanels: defaults.translucentPanels,
      sessionActivityGroups: defaults.sessionActivityGroups,
      reduceMotion: defaults.reduceMotion,
      showHostOnFocus: defaults.showHostOnFocus,
    });
  }

  return (
    <div>
      <SectionTitle>Appearance</SectionTitle>
      <SettingRow label="Density" htmlFor="appearance-density">
        <Select
          value={settings.density}
          onValueChange={(value) =>
            updateClientSettings({ density: value as 'compact' | 'comfortable' })
          }
        >
          <SelectTrigger id="appearance-density" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="compact">Compact</SelectItem>
            <SelectItem value="comfortable">Comfortable</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow label="Cursor style" htmlFor="appearance-cursor">
        <Select
          value={settings.cursorPackage}
          onValueChange={(value) =>
            updateClientSettings({ cursorPackage: value as CursorPackageId })
          }
        >
          <SelectTrigger id="appearance-cursor" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CURSOR_PACKAGES.map((cursorPackage) => (
              <SelectItem key={cursorPackage.id} value={cursorPackage.id}>
                {cursorPackage.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow label="Theme" htmlFor="appearance-preset">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Select
            value={settings.appearancePreset}
            onValueChange={(appearancePreset) => {
              if (isAppearancePreset(appearancePreset)) updateClientSettings({ appearancePreset });
            }}
          >
            <SelectTrigger id="appearance-preset" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(APPEARANCE_PRESETS).map(([id, { label }]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={themePref}
            onValueChange={(value) => {
              setThemePref(value as ThemePreference);
              applyTheme(value as ThemePreference);
            }}
          >
            <SelectTrigger aria-label="Colour mode" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="dark">Dark</SelectItem>
              <SelectItem value="light">Light</SelectItem>
              <SelectItem value="system">System</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </SettingRow>
      <FontSettings />
      <SettingRow label="Sidebar position" htmlFor="sidebar-position">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Select
            value={settings.sidebarPosition ?? 'left'}
            onValueChange={(value) => {
              if (isSidebarPosition(value)) updateClientSettings({ sidebarPosition: value });
            }}
          >
            <SelectTrigger id="sidebar-position" aria-label="Sidebar position" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SIDEBAR_POSITIONS.map((position) => (
                <SelectItem key={position} value={position}>
                  {position[0]!.toUpperCase() + position.slice(1)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={settings.sidebarAlignment}
            onValueChange={(sidebarAlignment) => {
              if (isSidebarAlignment(sidebarAlignment)) updateClientSettings({ sidebarAlignment });
            }}
          >
            <SelectTrigger aria-label="Sidebar alignment" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SIDEBAR_ALIGNMENTS.map((alignment) => (
                <SelectItem key={alignment} value={alignment}>
                  {alignment[0]!.toUpperCase() + alignment.slice(1)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </SettingRow>
      <SettingRow label="Session status bar" htmlFor="session-status-bar">
        <div className="flex items-center gap-2">
          <Switch
            id="session-status-bar"
            checked={settings.sessionStatusBar}
            onCheckedChange={(sessionStatusBar) => updateClientSettings({ sessionStatusBar })}
          />
          {settings.sessionStatusBar && (
            <Select
              value={settings.sessionStatusBarPosition}
              onValueChange={(sessionStatusBarPosition) => {
                if (isSidebarPosition(sessionStatusBarPosition))
                  updateClientSettings({ sessionStatusBarPosition });
              }}
            >
              <SelectTrigger aria-label="Session status bar position" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SIDEBAR_POSITIONS.map((position) => (
                  <SelectItem key={position} value={position}>
                    {position[0]!.toUpperCase() + position.slice(1)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </SettingRow>
      <SettingRow label="Project-based layout" htmlFor="project-based-layout">
        <Switch
          id="project-based-layout"
          checked={
            desktopProjectLayoutMode(settings.projectBasedLayout) ?? settings.projectBasedLayout
          }
          onCheckedChange={(checked) => {
            requestDesktopProjectLayoutMode(checked);
            updateClientSettings({ projectBasedLayout: checked });
          }}
        />
      </SettingRow>
      <SettingRow label="All projects in the session list" htmlFor="show-all-project-sessions">
        <Switch
          id="show-all-project-sessions"
          checked={settings.showAllProjectSessions}
          onCheckedChange={(checked) => updateClientSettings({ showAllProjectSessions: checked })}
        />
      </SettingRow>
      <SettingRow label="Session activity groups" htmlFor="session-activity-groups">
        <Switch
          id="session-activity-groups"
          checked={settings.sessionActivityGroups}
          onCheckedChange={(sessionActivityGroups) =>
            updateClientSettings({ sessionActivityGroups })
          }
        />
      </SettingRow>
      <SettingRow label="Translucent panels" htmlFor="translucent-panels">
        <Switch
          id="translucent-panels"
          checked={settings.translucentPanels}
          onCheckedChange={(translucentPanels) => updateClientSettings({ translucentPanels })}
        />
      </SettingRow>
      <SettingRow
        label="Claude Code sessions open in"
        description="Applies to tabs you have not switched yourself. Each tab keeps its own Chat or Terminal choice."
      >
        <Select
          value={agentSessionViewOf(settings)}
          onValueChange={(value) =>
            updateClientSettings({ agentSessionView: normaliseAgentSessionView(value) })
          }
        >
          <SelectTrigger className="w-36" aria-label="Claude Code sessions open in">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="chat">Chat</SelectItem>
            <SelectItem value="terminal">Terminal</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow label="Reduced animation and motion" htmlFor="reduce-motion">
        <Switch
          id="reduce-motion"
          checked={settings.reduceMotion}
          onCheckedChange={(reduceMotion) => updateClientSettings({ reduceMotion })}
        />
      </SettingRow>
      <SettingRow label="Show host when returning to the window" htmlFor="show-host-on-focus">
        <Switch
          id="show-host-on-focus"
          checked={settings.showHostOnFocus}
          onCheckedChange={(showHostOnFocus) => updateClientSettings({ showHostOnFocus })}
        />
      </SettingRow>
      <div className="mt-5 flex justify-end">
        <Button variant="secondary" onClick={restoreDefaults}>
          Restore to defaults
        </Button>
      </div>
      <div className="mt-5">
        <SectionTitle note="Host appearance stays outside Settings Sync.">Host</SectionTitle>
        <HostAppearance />
        <BackgroundSettings />
      </div>
    </div>
  );
}
