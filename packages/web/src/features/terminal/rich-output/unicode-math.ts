import type { MathMatch } from '../../editor/previews/markdown/math-delimiters';

export const UNICODE_MATH =
  /[α-ωΑ-Ωϕϑϵℂℕℚℝℤℒℓ∞∑∏∫∂∇⊤‖∥∈∉⊂⊆∪∩≈≠≤≥→↦×÷·⊙±−²³¹⁰⁴-⁹ⁱⁿ⁺⁻ᵀ₀-₉ₐ-ₜᵢ-ᵥⱼ]|[_^]\{|\^(?:\d|\\top\b)/;
const ATOM = /(?:\d+(?:\.\d+)?|[a-zA-Zα-ωΑ-Ωϕϑϵℂℕℚℝℤℒℓ∞…])/y;
const UNICODE_SCRIPT = /[²³¹⁰⁴-⁹ⁱⁿ⁺⁻ᵀ₀-₉₌ₐ-ₜᵢ-ᵥⱼ]+/y;
const SCRIPT_ATOM = /(?:[a-zA-Zα-ωΑ-Ωϕϑϵ⊤\d]|\\top\b)/y;
const SCRIPT_CONTENT =
  /(?:[ a-zA-Zα-ωΑ-Ωϕϑϵ\d₀-₉ₐ-ₜᵢ-ᵥⱼ⊤²³¹⁰⁴-⁹ⁱⁿ⁺⁻ᵀ_^.,;()[\]+*/=<>≠≤≥−-]+|\\top\b)/y;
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
};
const LARGE_OPERATORS: Record<string, string> = { '∑': '\\sum', '∏': '\\prod', '∫': '\\int' };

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

function readScripts(line: string, start: number, limit: number): { end: number; tex: string } {
  let end = start;
  while (end < limit) {
    UNICODE_SCRIPT.lastIndex = end;
    if (UNICODE_SCRIPT.test(line)) {
      end = UNICODE_SCRIPT.lastIndex;
      continue;
    }
    if (line[end] !== '_' && line[end] !== '^') break;
    const operand = end + 1;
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
    tex: line
      .slice(start, end)
      .replace(/_\{([a-zA-Z]{2,})\}/g, '_{\\mathrm{$1}}')
      .replace(/[\^_]⊤/g, (script) => `${script[0]}{\\top}`)
      .replace(/⊤/g, '\\top ')
      .replace(/ᵀ/g, '^{\\top}'),
  };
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
  const closers: string[] = [];
  let pos = start;
  let end = start;
  let tex = '';
  let needsOperand = true;
  let mayMultiply = false;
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
    const norm = delimiter === '||' || delimiter === '‖' || delimiter === '∥';
    const differential = integral && /^d([a-zα-ω])(?!\p{L})/u.exec(line.slice(pos));
    FUNCTION.lastIndex = pos;
    const fn = FUNCTION.exec(line);
    if (
      !needsOperand &&
      (pos === fraction?.start ||
        LARGE_OPERATORS[ch] ||
        ch === '∇' ||
        ch === '∂' ||
        (pos === end && fn) ||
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
      ATOM.lastIndex = pos;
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
        if (ch === '∫') integral = true;
      } else if (ch === '∇' || ch === '∂') {
        token = ch === '∇' ? '\\nabla' : '\\partial';
        const scripts = readScripts(line, next, limit);
        token += scripts.tex + ' ';
        next = scripts.end;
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
      } else if (ATOM.test(line)) {
        next = ATOM.lastIndex;
        token = line.slice(pos, next);
        needsOperand = false;
        mayMultiply = /^[A-ZΔ\d]/.test(token);
      } else return null;
    } else if (
      OPERATOR.test(ch) ||
      (ch === ',' && closers.length) ||
      (ch === ';' && closers.at(-1) === ']')
    ) {
      needsOperand = true;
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
  if (/[\p{L}\p{N}_^/\\]/u.test(line[end] ?? '') || /^\.\w/.test(line.slice(end, end + 2)))
    return null;
  return { length: end - start, tex, display: false };
}

export function matchUnicodeMathAt(line: string, start: number): MathMatch | null {
  if (start && !/[\s("'“‘,:;]/.test(line[start - 1]!)) return null;
  const match = readMathExpression(line, start);
  return match && UNICODE_MATH.test(line.slice(start, start + match.length)) ? match : null;
}
