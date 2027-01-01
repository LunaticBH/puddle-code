import type { MathMatch } from '../../editor/previews/markdown/math-delimiters';
import { SCRIPT_CHARACTERS } from './unicode-scripts';
import { readFactor, readScripts } from './unicode-atoms';
import {
  ACCENT,
  BINARY,
  DELIMITER_TEX,
  LARGE_OPERATORS,
  MATH_LETTER,
  PREFIX,
  ROOT,
  SYMBOL_SIGNAL,
} from './unicode-symbols';

const MATH_SIGNAL = new RegExp(
  String.raw`${MATH_LETTER}|[∞∂∇⊤‖∥∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−${SCRIPT_CHARACTERS}${SYMBOL_SIGNAL}]|[_^]\{|\^(?:\d|\\top\b)`,
  'u',
);
const ACCENT_MARK = new RegExp(`[${Object.keys(ACCENT).join('')}]`, 'u');
const ABSOLUTE_VALUE = /\|[ \t]*[^|\s][^|]*\|/;
const STRONG_LETTER = new RegExp(`^${MATH_LETTER}`, 'u');
const SCRIPT_START = String.raw`(?:[${SCRIPT_CHARACTERS}]|[ \t]*[_^]\{)`;
const ISOLATED_FACTOR = new RegExp(String.raw`^[a-zA-Z](?:${SCRIPT_START}|(?![\p{L}\p{N}]))`, 'u');
const MATH_ARGUMENT = new RegExp(
  String.raw`^\([ \t]*(?:[a-zA-Z]${SCRIPT_START}|${MATH_LETTER}(?:${SCRIPT_START}|(?![\p{L}\p{N}]))|[∇∂])`,
  'u',
);
const GREEK_RUN = /\p{Script=Greek}{2,8}(?=[ \t]*[=<>≈≠≤≥+−-])/uy;
const PRODUCT_LETTER = /^(?:[a-z]|(?=\p{Script=Greek})\p{Ll})/u;
const OPERATOR = /[=+*/<>∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−-]/;
const FUNCTION =
  /(?:(exp|log|ln|sin|cos|tan|tanh)(?![a-zA-Z])|(ReLU|GELU|SiLU|softmax|sigmoid)(?=[ \t]*\())/y;
const MAX_EXPRESSION_LENGTH = 512;
const CLOSERS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '‖': '‖',
  '∥': '∥',
  '||': '||',
  '|': '|',
  '⌊': '⌋',
  '⌈': '⌉',
  '⟨': '⟩',
};
const OPEN_TEX: Readonly<Record<string, string>> = {
  '{': '\\{',
  '‖': '\\lVert ',
  '∥': '\\lVert ',
  '||': '\\lVert ',
  '|': '\\lvert ',
};
const CLOSE_TEX: Readonly<Record<string, string>> = {
  '}': '\\}',
  '‖': '\\rVert',
  '∥': '\\rVert',
  '||': '\\rVert',
  '|': '\\rvert',
};

function hasMathSignal(text: string): boolean {
  return (
    MATH_SIGNAL.test(text) ||
    (/[\u0080-\u{10FFFF}]/u.test(text) && ACCENT_MARK.test(text.normalize('NFD')))
  );
}

/** Fast row prefilter. ASCII pipes need further evidence at the expression boundary. */
export function hasUnicodeMath(text: string): boolean {
  return hasMathSignal(text) || ABSOLUTE_VALUE.test(text);
}

export interface DrawnMath {
  fraction?: { start: number; length: number; tex: string };
  limits?: ReadonlyMap<number, { lower?: string; upper?: string }>;
}

/** Read one expression up to its prose boundary. A drawn fraction occupies one
 * operand on this row, and detached limits attach by their operator's offset. */
export function readMathExpression(
  line: string,
  start: number,
  drawn?: DrawnMath,
): MathMatch | null {
  const fraction = drawn?.fraction;
  const closers: Array<{ delimiter: string; tex: string }> = [];
  let pos = start;
  let end = start;
  let tex = '';
  let needsOperand = true;
  let mayMultiply = false;
  let spacedProduct = false;
  let previousMathLetter = false;
  let quantifier = false;
  let integral = false;
  const limit = Math.min(line.length, start + MAX_EXPRESSION_LENGTH);
  while (pos < limit) {
    const ch = line[pos]!;
    if (ch === ' ' || ch === '\t') {
      if (pos === start) return null;
      pos++;
      continue;
    }
    let token = ch;
    const delimiter = ch === '|' && line[pos + 1] === '|' ? '||' : ch;
    let next = pos + delimiter.length;
    const pipe = delimiter === '||' || delimiter === '‖' || delimiter === '∥' || delimiter === '|';
    const differential = integral && /^d([a-zα-ω])(?!\p{L})/u.exec(line.slice(pos));
    FUNCTION.lastIndex = pos;
    const fn = FUNCTION.exec(line);
    const tail = line.slice(pos, limit);
    const strongLetter = STRONG_LETTER.exec(tail)?.[0];
    const afterLetter = strongLetter ? tail.slice(strongLetter.length) : '';
    const isolatedMathLetter =
      !!strongLetter && (!/^[\p{L}\p{N}]/u.test(afterLetter) || ISOLATED_FACTOR.test(afterLetter));
    GREEK_RUN.lastIndex = pos;
    const greekProduct = !!strongLetter && GREEK_RUN.test(line);
    // Continue a mathematical product, but do not let the legacy one-factor
    // ASCII adjacency rule turn the beginning of a prose word into a product.
    const juxtaposed: boolean =
      !needsOperand &&
      ((spacedProduct && (ISOLATED_FACTOR.test(tail) || isolatedMathLetter || greekProduct)) ||
        (previousMathLetter && pos > end && isolatedMathLetter));
    if (
      !needsOperand &&
      (pos === fraction?.start ||
        LARGE_OPERATORS[ch] ||
        ch === '∇' ||
        ch === '∂' ||
        (pos === end && fn) ||
        juxtaposed ||
        (mayMultiply &&
          (/^[A-Z](?:[_^]|\(|\[)/.test(tail) ||
            ((pos === end || line[end - 1] === 'Δ') && PRODUCT_LETTER.test(tail)))))
    )
      needsOperand = true;
    const spacedArgument = spacedProduct && pos > end && MATH_ARGUMENT.test(tail);
    mayMultiply = false;
    spacedProduct = false;
    previousMathLetter = false;
    const closer = closers.at(-1);
    if (!needsOperand && delimiter === closer?.delimiter) {
      closers.pop();
      token = closer.tex;
    } else if (
      CLOSERS[delimiter] &&
      (needsOperand || (!pipe && pos === end) || spacedArgument) &&
      (delimiter !== '|' || closer?.delimiter !== '|')
    ) {
      const closing = CLOSERS[delimiter]!;
      closers.push({
        delimiter: closing,
        tex: CLOSE_TEX[closing] ?? DELIMITER_TEX[closing] ?? closing,
      });
      token = OPEN_TEX[delimiter] ?? DELIMITER_TEX[delimiter] ?? delimiter;
      needsOperand = true;
    } else if (!needsOperand && differential) {
      token = `\\,d${differential[1]}`;
      next = pos + differential[0].length;
      integral = false;
    } else if (needsOperand) {
      if (pos === fraction?.start) {
        token = fraction.tex;
        next = pos + fraction.length;
        needsOperand = false;
        mayMultiply = true;
      } else if (LARGE_OPERATORS[ch]) {
        const scripts = readScripts(line, next, limit);
        const limits = drawn?.limits?.get(pos);
        if (limits && scripts.tex) return null;
        token = LARGE_OPERATORS[ch]!;
        if (limits?.lower) token += `_{${limits.lower}}`;
        if (limits?.upper) token += `^{${limits.upper}}`;
        token += scripts.tex + ' ';
        next = scripts.end;
        if (/[∫∬∭∮∯∰]/.test(ch)) integral = true;
      } else if (ch === '∇' || ch === '∂') {
        token = ch === '∇' ? '\\nabla' : '\\partial';
        const scripts = readScripts(line, next, limit);
        token += scripts.tex + ' ';
        next = scripts.end;
      } else if (ROOT[ch]) {
        const operand = next + (/^[ \t]*/.exec(line.slice(next, limit))?.[0].length ?? 0);
        const group = line[operand] ?? '';
        if (group === '(' || group === '[' || group === '{') {
          closers.push({ delimiter: CLOSERS[group]!, tex: '}' });
          token = ROOT[ch] + '{';
          next = operand + 1;
        } else {
          const atom = readFactor(line, operand, limit);
          if (!atom) return null;
          token = `${ROOT[ch]}{${atom.tex}}`;
          next = atom.end;
          needsOperand = false;
        }
      } else if (PREFIX[ch]) {
        token = PREFIX[ch];
        if (ch !== '¬') quantifier = true;
        if (ch === '∃' && line[next] === '!') {
          token += '! ';
          next++;
        }
      } else if (fn) {
        next = pos + fn[0].length;
        token = fn[1] ? `\\${fn[1]} ` : `\\operatorname{${fn[2]}}`;
      } else if (
        ch === '-' ||
        ch === '−' ||
        ch === '+' ||
        (pos === start && drawn && /[=≈]/.test(ch))
      ) {
        // A unary sign may precede a delimited norm or a named function.
        if (line[pos + 1] === ' ' && pos === start && !/[=≈]/.test(ch)) return null;
      } else {
        const atom = readFactor(line, pos, limit);
        if (!atom) return null;
        next = atom.end;
        token = atom.tex;
        needsOperand = false;
        mayMultiply = /^[A-ZΔ\d]/.test(ch) || !!atom.decorated;
        spacedProduct = juxtaposed || greekProduct || !!atom.decorated || /^\d/.test(ch);
        previousMathLetter = !!strongLetter;
      }
    } else if (OPERATOR.test(ch) || BINARY[ch] || ((ch === ',' || ch === ';') && closers.length)) {
      token = BINARY[ch] ?? ch;
      needsOperand = true;
    } else if (ch === ':' && quantifier && !closers.length) {
      token = '\\colon ';
      needsOperand = true;
      quantifier = false;
    } else break;
    tex += line.slice(end, pos) + token;
    if (!needsOperand) {
      const scripts = readScripts(line, next, limit);
      if (scripts.end !== next) mayMultiply = true;
      tex += scripts.tex;
      next = scripts.end;
    }
    end = pos = next;
  }
  if (needsOperand || closers.length || end - start >= MAX_EXPRESSION_LENGTH) return null;
  if (/^[\p{L}\p{N}\p{M}_^/⁄\\]/u.test(line.slice(end)) || /^\.\w/.test(line.slice(end, end + 2)))
    return null;
  return { length: end - start, tex, display: false };
}

export function matchUnicodeMathAt(line: string, start: number): MathMatch | null {
  if (start && !/[\s("'“‘,:;]/.test(line[start - 1]!)) return null;
  const match = readMathExpression(line, start);
  if (!match) return null;
  const source = line.slice(start, start + match.length);
  const wholeLine = line.trim() === source;
  // Spaced bare bars in running text also occur in shell pipelines.
  if (!wholeLine && /^\|[ \t]/.test(source) && source.endsWith('|')) return null;
  if (hasMathSignal(source)) return match;
  // Compact ASCII absolute value can also look like a shell pipe. Without
  // another mathematical signal, require the source to own the whole line.
  return wholeLine && ABSOLUTE_VALUE.test(source) ? match : null;
}
