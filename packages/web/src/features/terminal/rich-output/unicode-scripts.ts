// Unicode 16 compatibility superscripts and subscripts, including the
// separately encoded modifier letters. Keep ordinary ordinal and trademark
// signs out of the math detector.
const SUPERSCRIPTS =
  String.raw`\u{B2}-\u{B3}\u{B9}\u{2B0}-\u{2B8}\u{2E0}-\u{2E4}\u{10FC}` +
  String.raw`\u{1D2C}-\u{1D2E}\u{1D30}-\u{1D3A}\u{1D3C}-\u{1D4D}\u{1D4F}-\u{1D61}\u{1D78}\u{1D9B}-\u{1DBF}` +
  String.raw`\u{2070}-\u{2071}\u{2074}-\u{207F}\u{2C7D}\u{2D6F}\u{A69C}-\u{A69D}\u{A770}\u{A7F2}-\u{A7F4}\u{A7F8}-\u{A7F9}\u{AB5C}-\u{AB5F}\u{AB69}` +
  String.raw`\u{10781}-\u{10785}\u{10787}-\u{107B0}\u{107B2}-\u{107BA}\u{1E030}-\u{1E050}\u{1E06B}-\u{1E06D}`;
const SUBSCRIPTS = String.raw`\u{1D62}-\u{1D6A}\u{2080}-\u{208E}\u{2090}-\u{209C}\u{2C7C}\u{1E051}-\u{1E06A}`;

export const SCRIPT_CHARACTERS = SUPERSCRIPTS + SUBSCRIPTS;
const scriptRuns = new RegExp(`([${SUPERSCRIPTS}]+)|[${SUBSCRIPTS}]+`, 'gu');

/** Normalise only script characters, leaving ordinary text and mathematical symbols intact. */
export function unicodeScriptsToTex(source: string): string {
  return source.replace(scriptRuns, (run, superscript?: string) => {
    const content = [...run]
      .map((character) => (character === 'ᵀ' ? '\\top ' : character.normalize('NFKC')))
      .join('')
      .trimEnd();
    return `${superscript ? '^' : '_'}{${content}}`;
  });
}
