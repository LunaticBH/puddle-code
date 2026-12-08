export type LatexEngine = 'pdflatex' | 'xelatex' | 'lualatex';
export type LatexCompiler = 'latexmk' | 'tectonic' | LatexEngine;

export interface LatexHostCapabilities {
  available: boolean;
  preferred: LatexCompiler | null;
  engines: LatexEngine[];
  synctex: boolean;
}

export const LATEX_ENGINES = [
  'pdflatex',
  'xelatex',
  'lualatex',
] as const satisfies readonly LatexEngine[];

export const LATEX_TOOLS = [
  'latexmk',
  'tectonic',
  ...LATEX_ENGINES,
  'bibtex',
  'biber',
  'synctex',
] as const;

export type LatexTool = (typeof LATEX_TOOLS)[number];

export interface LatexToolchain {
  paths: Partial<Record<LatexTool, string>>;
  searchPath: string;
  /**
   * Engines that are MiKTeX programs on a Windows host. They run with
   * `--disable-installer`: MiKTeX's default asks before installing a missing
   * package, through a dialogue that would open on the desktop during a hidden
   * build and hold it until the compile timeout. The build fails instead, with
   * the missing file in its log.
   */
  miktex?: readonly LatexEngine[];
}

export function capabilitiesOf(toolchain: LatexToolchain): LatexHostCapabilities {
  const engines = LATEX_ENGINES.filter((engine) => toolchain.paths[engine] !== undefined);
  const preferred: LatexCompiler | null = toolchain.paths.latexmk
    ? 'latexmk'
    : toolchain.paths.tectonic
      ? 'tectonic'
      : (engines[0] ?? null);
  return {
    available: preferred !== null,
    preferred,
    engines,
    synctex: toolchain.paths.synctex !== undefined,
  };
}
