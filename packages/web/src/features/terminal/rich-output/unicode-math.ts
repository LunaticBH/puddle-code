import type { MathMatch } from '../../editor/previews/markdown/math-delimiters';

export const UNICODE_MATH = /[α-ωΑ-Ωϕϑϵℂℕℚℝℤℒ∞∑‖∥∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−²³¹⁰⁴-⁹ⁱⁿ⁺⁻₀-₉ₐ-ₜᵢ-ᵥⱼ]/;
const ATOM = /(?:\d+(?:\.\d+)?|[a-zA-Zα-ωΑ-Ωϕϑϵℂℕℚℝℤℒ∞…])/y;
const SCRIPT =
  /(?:[²³¹⁰⁴-⁹ⁱⁿ⁺⁻₀-₉₌ₐ-ₜᵢ-ᵥⱼ]|[_^](?:\{[ a-zA-Zα-ωΑ-Ωϕϑϵ\d₀-₉ₐ-ₜᵢ-ᵥⱼ+=≠−-]+\}|[a-zA-Zα-ωΑ-Ωϕϑϵ\d]))+/y;
const OPERATOR = /[=+*/<>∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−-]/;
const FUNCTION = /(?:exp|log)(?![a-zA-Z])/y;
const CLOSERS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '‖': '‖', '∥': '∥' };

export interface DrawnFraction {
  start: number;
  length: number;
  tex: string;
  sumLimits: Map<number, string>;
}

/** Read one expression up to its prose boundary. A drawn fraction occupies one
 * operand on this row. A limit written below a sum belongs to that operator. */
export function readMathExpression(
  line: string,
  start: number,
  fraction?: DrawnFraction,
): MathMatch | null {
  const closers: string[] = [];
  let pos = start;
  let end = start;
  let tex = '';
  let needsOperand = true;
  while (pos < line.length && pos - start < 512) {
    const ch = line[pos]!;
    if (ch === ' ' || ch === '\t') {
      if (pos === start) return null;
      pos++;
      continue;
    }
    let token = ch;
    let next = pos + 1;
    const norm = ch === '‖' || ch === '∥';
    if (!needsOperand && ch === closers.at(-1)) {
      closers.pop();
      if (norm) token = '\\rVert';
      if (ch === '}') token = '\\}';
    } else if (CLOSERS[ch] && (needsOperand || (!norm && pos === end))) {
      closers.push(CLOSERS[ch]!);
      if (norm) token = '\\lVert ';
      if (ch === '{') token = '\\{';
      needsOperand = true;
    } else if (needsOperand) {
      ATOM.lastIndex = FUNCTION.lastIndex = pos;
      if (pos === fraction?.start) {
        token = fraction.tex;
        next = pos + fraction.length;
        needsOperand = false;
      } else if (ch === '∑') {
        SCRIPT.lastIndex = next;
        const scripts = SCRIPT.exec(line)?.[0] ?? '';
        const limit = fraction?.sumLimits.get(pos);
        if (limit && scripts) return null;
        token = '\\sum' + (limit ? `_{${limit}}` : scripts) + ' ';
        next += scripts.length;
      } else if (FUNCTION.test(line)) {
        next = FUNCTION.lastIndex;
        token = '\\' + line.slice(pos, next) + ' ';
      } else if (ch === '-' || ch === '−' || ch === '+') {
        // A unary sign may precede a delimited norm or a named function.
        if (line[pos + 1] === ' ' && pos === start) return null;
      } else if (ATOM.test(line)) {
        next = ATOM.lastIndex;
        token = line.slice(pos, next);
        needsOperand = false;
      } else return null;
    } else if (OPERATOR.test(ch) || (ch === ',' && closers.length)) {
      needsOperand = true;
    } else break;
    tex += line.slice(end, pos) + token;
    if (!needsOperand) {
      SCRIPT.lastIndex = next;
      const scripts = SCRIPT.exec(line)?.[0] ?? '';
      tex += scripts.replace(/_\{([a-zA-Z]{2,})\}/g, '_{\\mathrm{$1}}');
      next += scripts.length;
    }
    end = pos = next;
  }
  if (needsOperand || closers.length || end - start >= 512) return null;
  if (/[\p{L}\p{N}_^/\\]/u.test(line[end] ?? '') || /^\.\w/.test(line.slice(end, end + 2)))
    return null;
  return { length: end - start, tex, display: false };
}

export function matchUnicodeMathAt(line: string, start: number): MathMatch | null {
  if (start && !/[\s("'“‘,:;]/.test(line[start - 1]!)) return null;
  const match = readMathExpression(line, start);
  return match && UNICODE_MATH.test(line.slice(start, start + match.length)) ? match : null;
}
