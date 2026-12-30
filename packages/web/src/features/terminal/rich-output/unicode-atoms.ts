import { SCRIPT_CHARACTERS, unicodeScriptsToTex } from './unicode-scripts';
import { ACCENT, DELIMITER_TEX, isVulgarFraction, MATH_LETTER, POSTFIX } from './unicode-symbols';

const ATOM = /(?:\d+(?:\.\d+)?|\p{L}|[∞…∅])/uy;
const BASE = new RegExp(String.raw`^(?:[a-zA-Z∞…∅]|${MATH_LETTER})`, 'u');
const UNICODE_SCRIPT = new RegExp(`[${SCRIPT_CHARACTERS}]+`, 'uy');
const SCRIPT_ATOM = new RegExp(String.raw`(?:[a-zA-Z⊤\d]|${MATH_LETTER}|\\top\b)`, 'uy');
const SCRIPT_DELIMITERS = Object.keys(DELIMITER_TEX).join('');
const SCRIPT_DELIMITER = new RegExp(`[${SCRIPT_DELIMITERS}]`, 'gu');
const SCRIPT_CONTENT = new RegExp(
  String.raw`(?:[ a-zA-Z\d${SCRIPT_CHARACTERS}${SCRIPT_DELIMITERS}⊤_^.,;()[\]+*/=<>≠≤≥−-]+|${MATH_LETTER}|\\top\b)`,
  'uy',
);
const SCRIPT_SPACE = /[ \t]+(?=[_^]\{)/y;

function scriptGroupEnd(line: string, start: number, limit: number): number {
  let depth = 1;
  let pos = start + 1;
  while (pos < limit) {
    if (line[pos] === '{') {
      depth++;
      pos++;
    } else if (line[pos] === '}') {
      if (--depth === 0) return pos + 1;
      pos++;
    } else {
      SCRIPT_CONTENT.lastIndex = pos;
      if (!SCRIPT_CONTENT.test(line)) break;
      pos = SCRIPT_CONTENT.lastIndex;
    }
  }
  return start;
}

export function readScripts(
  line: string,
  start: number,
  limit: number,
): { end: number; tex: string } {
  let end = start;
  while (end < limit) {
    UNICODE_SCRIPT.lastIndex = end;
    if (UNICODE_SCRIPT.test(line)) {
      end = UNICODE_SCRIPT.lastIndex;
      continue;
    }
    SCRIPT_SPACE.lastIndex = end;
    const marker = SCRIPT_SPACE.test(line) ? SCRIPT_SPACE.lastIndex : end;
    if (line[marker] !== '_' && line[marker] !== '^') break;
    const operand = marker + 1;
    if (line[operand] === '{') {
      const close = scriptGroupEnd(line, operand, limit);
      if (close === operand || close === operand + 2) break;
      end = close;
    } else {
      SCRIPT_ATOM.lastIndex = operand;
      if (!SCRIPT_ATOM.test(line)) break;
      end = SCRIPT_ATOM.lastIndex;
    }
  }
  if (end === start) return { end, tex: '' };
  return {
    end,
    tex: unicodeScriptsToTex(
      line
        .slice(start, end)
        .replace(/_\{([a-zA-Z]{2,})\}/g, '_{\\mathrm{$1}}')
        .replace(/[\^_]⊤/g, (script) => `${script[0]}{\\top}`)
        .replace(/⊤/g, '\\top ')
        .replace(SCRIPT_DELIMITER, (delimiter) => DELIMITER_TEX[delimiter]!.trimEnd() + ' '),
    ),
  };
}

interface Atom {
  end: number;
  tex: string;
  decorated?: boolean;
}

function readAtom(line: string, start: number): Atom | undefined {
  const char = line[start] ?? '';
  if (isVulgarFraction(char)) {
    const [numerator, denominator] = char.normalize('NFKC').split('⁄');
    return { end: start + 1, tex: `\\frac{${numerator}}{${denominator}}` };
  }
  ATOM.lastIndex = start;
  const match = ATOM.exec(line);
  if (!match) return;
  const raw = match[0];
  let end = ATOM.lastIndex;
  if (/^\d/.test(raw)) return { end, tex: raw };
  const [base, ...marks] = [...raw.normalize('NFD')];
  if (!BASE.test(base!) || marks.some((mark) => !ACCENT[mark])) return;
  while (ACCENT[line[end] ?? '']) marks.push(line[end++]!);
  let tex = base === '∅' ? '\\emptyset ' : base!;
  for (const mark of marks) tex = `\\${ACCENT[mark]}{${tex}}`;
  return { end, tex, decorated: marks.length > 0 };
}

function readPostfix(line: string, atom: Atom, limit: number): Atom {
  let end = atom.end;
  let superscript = '';
  while (end < limit && POSTFIX[line[end]!]) superscript += POSTFIX[line[end++]!];
  const scripts = readScripts(line, end, limit);
  const base = superscript ? `${atom.tex}^{${superscript.trimEnd()}}` : atom.tex;
  return {
    end: scripts.end,
    tex: superscript && scripts.tex.includes('^') ? `{${base}}${scripts.tex}` : base + scripts.tex,
    decorated: atom.decorated || end !== atom.end || scripts.end !== end,
  };
}

const FRACTION_TOP = /[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?=⁄)/y;
const FRACTION_BOTTOM = /[₀-₉]+/y;

function readFraction(line: string, top: Atom, limit: number): Atom {
  if (line[top.end] !== '⁄') return top;
  const start = top.end + 1;
  FRACTION_BOTTOM.lastIndex = start;
  const digits = FRACTION_BOTTOM.exec(line);
  const denominator = readAtom(line, start);
  const bottom = digits
    ? { end: FRACTION_BOTTOM.lastIndex, tex: digits[0].normalize('NFKC') }
    : denominator && readPostfix(line, denominator, limit);
  return bottom ? { end: bottom.end, tex: `\\frac{${top.tex}}{${bottom.tex}}` } : top;
}

export function readFactor(line: string, pos: number, limit: number): Atom | undefined {
  FRACTION_TOP.lastIndex = pos;
  const numerator = FRACTION_TOP.exec(line);
  if (numerator)
    return readFraction(
      line,
      { end: FRACTION_TOP.lastIndex, tex: numerator[0].normalize('NFKC') },
      limit,
    );
  const atom = readAtom(line, pos);
  if (atom) return readFraction(line, readPostfix(line, atom, limit), limit);
}
