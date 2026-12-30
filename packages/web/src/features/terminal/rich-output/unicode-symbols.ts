export const MATH_LETTER = String.raw`(?:(?=\p{Script=Greek}|\p{Math})\p{L})`;

// Use the same symbol tables for detection and conversion so new notation
// cannot match the fast prefilter while remaining unknown to the parser.
export const BINARY: Readonly<Record<string, string>> = {
  '∧': '\\land ',
  '∨': '\\lor ',
  '⊻': '\\veebar ',
  '⇒': '\\Rightarrow ',
  '⇐': '\\Leftarrow ',
  '⇔': '\\Leftrightarrow ',
  '←': '\\leftarrow ',
  '↔': '\\leftrightarrow ',
  '≡': '\\equiv ',
  '≢': '\\not\\equiv ',
  '≅': '\\cong ',
  '∼': '\\sim ',
  '≃': '\\simeq ',
  '⊗': '\\otimes ',
  '⊕': '\\oplus ',
  '⊖': '\\ominus ',
  '⊘': '\\oslash ',
  '⋅': '\\cdot ',
  '∘': '\\circ ',
  '⊥': '\\perp ',
  '∣': '\\mid ',
  '∤': '\\nmid ',
  '⊃': '\\supset ',
  '⊇': '\\supseteq ',
  '⊄': '\\not\\subset ',
  '∖': '\\setminus ',
  '∝': '\\propto ',
};
export const PREFIX: Readonly<Record<string, string>> = {
  '∀': '\\forall ',
  '∃': '\\exists ',
  '∄': '\\nexists ',
  '¬': '\\neg ',
};
export const ACCENT: Readonly<Record<string, string>> = {
  '\u0302': 'hat',
  '\u0303': 'tilde',
  '\u0304': 'bar',
  '\u0305': 'overline',
  '\u0306': 'breve',
  '\u0307': 'dot',
  '\u0308': 'ddot',
  '\u030C': 'check',
  '\u20D7': 'vec',
  '\u0332': 'underline',
};
export const POSTFIX: Readonly<Record<string, string>> = {
  '′': '\\prime ',
  '″': '\\prime\\prime ',
  '‴': '\\prime\\prime\\prime ',
  '⁗': '\\prime\\prime\\prime\\prime ',
  '†': '\\dagger ',
  '‡': '\\ddagger ',
};
export const ROOT: Readonly<Record<string, string>> = {
  '√': '\\sqrt',
  '∛': '\\sqrt[3]',
  '∜': '\\sqrt[4]',
};
export const DELIMITER_TEX: Readonly<Record<string, string>> = {
  '⌊': '\\lfloor ',
  '⌋': '\\rfloor',
  '⌈': '\\lceil ',
  '⌉': '\\rceil',
  '⟨': '\\langle ',
  '⟩': '\\rangle',
};
export const LARGE_OPERATORS: Readonly<Record<string, string>> = {
  '∑': '\\sum',
  '∏': '\\prod',
  '∫': '\\int',
  '∬': '\\iint',
  '∭': '\\iiint',
  '∮': '\\oint',
  '∯': '\\oiint',
  '∰': '\\oiiint',
};
const VULGAR_FRACTION = /[¼-¾⅐-⅞↉]/;
export function isVulgarFraction(character: string): boolean {
  return VULGAR_FRACTION.test(character);
}

export const SYMBOL_SIGNAL =
  Object.keys(BINARY).join('') +
  Object.keys(PREFIX).join('') +
  Object.keys(ACCENT).join('') +
  Object.keys(POSTFIX).join('') +
  Object.keys(ROOT).join('') +
  Object.keys(LARGE_OPERATORS).join('') +
  Object.keys(DELIMITER_TEX).join('') +
  '∅ℵ⁄¼-¾⅐-⅞↉';
