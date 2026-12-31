import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import {
  appearanceFont,
  CODE_FONTS,
  EDITOR_FONT_SIZE,
  UI_FONTS,
} from '../../../lib/appearance/fonts';
import { updateClientSettings, useClientSettings } from '../../../lib/settings/client-settings';
import { NumberField, SettingRow } from '../parts';

export function FontSettings() {
  const settings = useClientSettings();
  const rows = [
    {
      label: 'UI',
      font: 'uiFont',
      size: 'uiFontSize',
      options: UI_FONTS,
      id: 'ui-font',
      min: 12,
      max: 24,
      step: 0.5,
    },
    {
      label: 'Terminal',
      font: 'terminalFont',
      size: 'terminalFontSize',
      options: CODE_FONTS,
      id: 'terminal-font',
      min: 9,
      max: 24,
      step: 1,
    },
    {
      label: 'Editor',
      font: 'editorFont',
      size: 'editorFontSize',
      options: CODE_FONTS,
      id: 'editor-font',
      ...EDITOR_FONT_SIZE,
    },
  ] as const;

  return rows.map(({ label, font, size, options, id, min, max, step }) => {
    const changeFont = (value: string) => {
      const selected = options.find((option) => option === value);
      if (selected) updateClientSettings({ [font]: selected });
    };
    return (
      <SettingRow key={id} label={label + ' font'} htmlFor={id}>
        <Select value={settings[font]} onValueChange={changeFont}>
          <SelectTrigger
            id={id}
            style={{ fontFamily: appearanceFont(settings[font], font !== 'uiFont') }}
            aria-label={label + ' font'}
            className="w-32 sm:w-40"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => {
              const fontFamily = appearanceFont(option, font !== 'uiFont');
              return (
                <SelectItem
                  key={option}
                  value={option}
                  style={{ fontFamily }}
                  detail={
                    <span aria-hidden="true" className="ml-auto pl-3 opacity-70">
                      {font === 'uiFont' ? 'Aa 012' : '0O 1lI'}
                    </span>
                  }
                >
                  {option}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <NumberField
          id={id + '-size'}
          ariaLabel={label + ' font size'}
          min={min}
          max={max}
          step={step}
          className="w-14 tabular-nums sm:w-20"
          value={settings[size]}
          onCommit={(value) => updateClientSettings({ [size]: value })}
        />
      </SettingRow>
    );
  });
}
