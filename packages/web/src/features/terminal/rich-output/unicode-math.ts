import type { MathMatch } from '../../editor/previews/markdown/math-delimiters';

export const UNICODE_MATH =
  /[α-ωΑ-Ωϕϑϵℂℕℚℝℤℒℓ∞∑∏∫∂∇⊤‖∥∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−²³¹⁰⁴-⁹ⁱⁿ⁺⁻₀-₉ₐ-ₜᵢ-ᵥⱼ]|[_^]\{/;
const ATOM = /(?:\d+(?:\.\d+)?|[a-zA-Zα-ωΑ-Ωϕϑϵℂℕℚℝℤℒℓ∞…])/y;
const SCRIPT =
  /(?:[²³¹⁰⁴-⁹ⁱⁿ⁺⁻₀-₉₌ₐ-ₜᵢ-ᵥⱼ]|[_^](?:\{[ a-zA-Zα-ωΑ-Ωϕϑϵ\d₀-₉ₐ-ₜᵢ-ᵥⱼ⊤+=≠−-]+\}|[a-zA-Zα-ωΑ-Ωϕϑϵ⊤\d]))+/y;
const OPERATOR = /[=+*/<>∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−-]/;
const FUNCTION = /(?:exp|log)(?![a-zA-Z])/y;
const CLOSERS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '‖': '‖',
  '∥': '∥',
  '||': '||',
};
const LARGE_OPERATORS: Record<string, string> = { '∑': '\\sum', '∏': '\\prod', '∫': '\\int' };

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
  const closers: string[] = [];
  let pos = start;
  let end = start;
  let tex = '';
  let needsOperand = true;
  let mayMultiply = false;
  let integral = false;
  while (pos < line.length && pos - start < 512) {
    const ch = line[pos]!;
    if (ch === ' ' || ch === '\t') {
      if (pos === start) return null;
      pos++;
      continue;
    }
    let token = ch;
    const delimiter = ch === '|' && line[pos + 1] === '|' ? '||' : ch;
    let next = pos + delimiter.length;
    const norm = delimiter === '||' || delimiter === '‖' || delimiter === '∥';
    const differential = integral && /^d([a-zα-ω])(?!\p{L})/u.exec(line.slice(pos));
    if (
      !needsOperand &&
      (pos === fraction?.start ||
        LARGE_OPERATORS[ch] ||
        ch === '∇' ||
        ch === '∂' ||
        (mayMultiply && (pos === end || line[end - 1] === 'Δ') && /^[a-zα-ω]/.test(ch)))
    )
      needsOperand = true;
    mayMultiply = false;
    if (!needsOperand && delimiter === closers.at(-1)) {
      closers.pop();
      if (norm) token = '\\rVert';
      if (ch === '}') token = '\\}';
    } else if (CLOSERS[delimiter] && (needsOperand || (!norm && pos === end))) {
      closers.push(CLOSERS[delimiter]!);
      if (norm) token = '\\lVert ';
      if (ch === '{') token = '\\{';
      needsOperand = true;
    } else if (!needsOperand && differential) {
      token = `\\,d${differential[1]}`;
      next = pos + differential[0].length;
      integral = false;
    } else if (needsOperand) {
      ATOM.lastIndex = FUNCTION.lastIndex = pos;
      if (pos === fraction?.start) {
        token = fraction.tex;
        next = pos + fraction.length;
        needsOperand = false;
        mayMultiply = true;
      } else if (LARGE_OPERATORS[ch]) {
        SCRIPT.lastIndex = next;
        const scripts = SCRIPT.exec(line)?.[0] ?? '';
        const limits = drawn?.limits?.get(pos);
        if (limits && scripts) return null;
        token = LARGE_OPERATORS[ch]!;
        if (limits?.lower) token += `_{${limits.lower}}`;
        if (limits?.upper) token += `^{${limits.upper}}`;
        token += scripts + ' ';
        next += scripts.length;
        if (ch === '∫') integral = true;
      } else if (ch === '∇' || ch === '∂') {
        token = ch === '∇' ? '\\nabla' : '\\partial';
        SCRIPT.lastIndex = next;
        const scripts = SCRIPT.exec(line)?.[0] ?? '';
        token += scripts + ' ';
        next += scripts.length;
      } else if (FUNCTION.test(line)) {
        next = FUNCTION.lastIndex;
        token = '\\' + line.slice(pos, next) + ' ';
      } else if (
        ch === '-' ||
        ch === '−' ||
        ch === '+' ||
        (pos === start && drawn && /[=≈]/.test(ch))
      ) {
        // A unary sign may precede a delimited norm or a named function.
        if (line[pos + 1] === ' ' && pos === start && !/[=≈]/.test(ch)) return null;
      } else if (ATOM.test(line)) {
        next = ATOM.lastIndex;
        token = line.slice(pos, next);
        needsOperand = false;
        mayMultiply = /^[A-ZΔ\d]/.test(token);
      } else return null;
    } else if (OPERATOR.test(ch) || (ch === ',' && closers.length)) {
      needsOperand = true;
    } else break;
    tex += line.slice(end, pos) + token;
    if (!needsOperand) {
      SCRIPT.lastIndex = next;
      const scripts = SCRIPT.exec(line)?.[0] ?? '';
      tex += scripts.replace(/_\{([a-zA-Z]{2,})\}/g, '_{\\mathrm{$1}}').replace(/⊤/g, '\\top ');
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
