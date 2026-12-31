export const UI_FONTS = [
  'Ubuntu Sans',
  'System',
  'Arial',
  'EB Garamond',
  'Georgia',
  'Lato',
  'Lora',
  'Source Sans 3',
  'Verdana',
] as const;
export const CODE_FONTS = [
  'Ubuntu Sans Mono',
  'System',
  'Inconsolata',
  'JetBrains Mono',
  'Menlo',
  'Consolas',
  'Courier New',
] as const;

export type UiFont = (typeof UI_FONTS)[number];
export type CodeFont = (typeof CODE_FONTS)[number];

export const EDITOR_FONT_SIZE = { min: 9, max: 32, step: 0.5 } as const;

export function appearanceFont(family: unknown, monospace = false): string {
  const names: readonly string[] = monospace ? CODE_FONTS : UI_FONTS;
  const fallback = monospace ? 'ui-monospace, monospace' : 'system-ui, sans-serif';
  const selected = typeof family === 'string' && names.includes(family) ? family : names[0];
  if (selected === 'EB Garamond' || selected === 'Georgia' || selected === 'Lora')
    return `"${selected}", serif`;
  return selected === 'System' ? fallback : `"${selected}", ${fallback}`;
}
