import type { IBufferCell, ITheme, Terminal } from '@xterm/xterm';

export interface RipplePalette {
  theme: ITheme;
  ansi?: string[];
  boldBright?: boolean;
  link?: (cell: IBufferCell) => string | undefined;
}

// xterm 6 exposes cells through its public buffer API, but not their extended
// underline attributes or OSC 8 targets. Keep the version-specific, read-only
// bridge here; missing internals fall back to public styles, never another parser.
export type ExtendedCell = IBufferCell & {
  getUnderlineStyle?: () => number;
  getUnderlineColor?: () => number;
  isUnderlineColorPalette?: () => boolean;
  isUnderlineColorRGB?: () => boolean;
  extended?: { urlId?: number };
};

export function ripplePalette(terminal: Terminal, agentType?: string): RipplePalette {
  const core = (
    terminal as unknown as {
      _core?: {
        _themeService?: {
          colors?: {
            foreground: { rgba: number };
            background: { rgba: number };
            ansi: { rgba: number }[];
          };
        };
        _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined };
      };
    }
  )._core;
  const colours = core?._themeService?.colors;
  const hex = (colour: { rgba: number }) => `#${(colour.rgba >>> 8).toString(16).padStart(6, '0')}`;
  const theme = {
    ...terminal.options.theme,
    ...(colours && { foreground: hex(colours.foreground), background: hex(colours.background) }),
  };
  // OpenCode paints its own canvas, independently of the terminal's defaults.
  // Its outside margin gives the canvas colours, not a message/highlight colour.
  if (agentType === 'opencode' && terminal.buffer.active.type === 'alternate') {
    const cell = terminal.buffer.active.getLine(terminal.buffer.active.viewportY)?.getCell(0);
    if (cell?.isBgRGB()) theme.background = `#${cell.getBgColor().toString(16).padStart(6, '0')}`;
    else if (cell?.isBgPalette() && colours)
      theme.background = hex(colours.ansi[cell.getBgColor()]!);
    if (cell?.isFgRGB()) theme.foreground = `#${cell.getFgColor().toString(16).padStart(6, '0')}`;
    else if (cell?.isFgPalette() && colours)
      theme.foreground = hex(colours.ansi[cell.getFgColor()]!);
  }
  return {
    theme,
    ansi: colours?.ansi.map(hex),
    boldBright: terminal.options.drawBoldTextInBrightColors,
    link: (cell) => {
      if (cell.isInvisible()) return;
      const id = (cell as ExtendedCell).extended?.urlId;
      const uri = id ? core?._oscLinkService?.getLinkData(id)?.uri : undefined;
      return uri && /^(?:https?:\/\/|file:\/)/i.test(uri) ? uri : undefined;
    },
  };
}

/** Cursor visibility is not yet exposed on xterm's public buffer API. */
export function rippleCursorVisible(terminal: Terminal): boolean {
  return !(terminal as unknown as { _core?: { coreService?: { isCursorHidden?: boolean } } })._core
    ?.coreService?.isCursorHidden;
}
