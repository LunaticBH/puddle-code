import type { CodeFont, UiFont } from './fonts';

interface PresetFonts {
  uiFont: UiFont;
  uiFontSize: number;
  terminalFont: CodeFont;
  terminalFontSize: number;
  editorFont: CodeFont;
  editorFontSize: number;
}

export const APPEARANCE_PRESETS = {
  'puddle-4': {
    label: 'Puddle 4',
    fonts: {
      uiFont: 'Ubuntu Sans',
      uiFontSize: 16,
      terminalFont: 'Ubuntu Sans Mono',
      terminalFontSize: 13,
      editorFont: 'Ubuntu Sans Mono',
      editorFontSize: 14,
    },
  },
  'puddle-6': {
    label: 'Puddle 6',
    fonts: {
      uiFont: 'Verdana',
      uiFontSize: 15,
      terminalFont: 'JetBrains Mono',
      terminalFontSize: 14,
      editorFont: 'JetBrains Mono',
      editorFontSize: 14,
    },
  },
} as const satisfies Record<string, { label: string; fonts: PresetFonts }>;

export type AppearancePreset = keyof typeof APPEARANCE_PRESETS;
export const DEFAULT_APPEARANCE_PRESET: AppearancePreset = 'puddle-6';

export function isAppearancePreset(value: unknown): value is AppearancePreset {
  return typeof value === 'string' && Object.hasOwn(APPEARANCE_PRESETS, value);
}
