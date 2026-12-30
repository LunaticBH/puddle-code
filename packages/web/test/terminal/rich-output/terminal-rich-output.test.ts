import { describe, expect, it, vi } from 'vitest';
import { terminalRichBlocks } from '../../../src/features/terminal/rich-output/rich-output-buffer';
import { bufferWithLines } from '../../helpers/terminal-buffer';
import { renderMathHtml } from '../../../src/features/editor/previews/markdown/math';
import { matchUnicodeMathAt } from '../../../src/features/terminal/rich-output/unicode-math';

function scan(text: string, viewport = 0, visibleRows = 24) {
  const buffer = bufferWithLines(
    text.split('\n').map((text) => ({ text })),
    100,
  );
  return terminalRichBlocks(buffer, 100, viewport, visibleRows);
}

describe('terminal rich output', () => {
  it('recognises an unfenced flowchart with subgraphs and blank lines, stopping at prose', () => {
    const source =
      'flowchart TB\n  A[User]\n\n  subgraph APP[Application]\n    B[Model]\n  end\n\n  A <--> B';
    const blocks = scan(`Unsupported diagram:\n${source}\n\nThe next paragraph.`);
    expect(blocks).toEqual([
      expect.objectContaining({
        kind: 'mermaid',
        source,
        start: { row: 1, col: 0 },
        end: { row: 8, col: 9 },
      }),
    ]);
  });

  it('recognises raw sequence diagrams without swallowing the following prompt', () => {
    const source =
      'sequenceDiagram\n  participant Client\n  Client->>Server: Hello\n  Server-->>Client: Reply';
    expect(scan(`${source}\n› Continue`)[0]?.source).toBe(source);
  });

  it('supports fenced Mermaid diagram types and fenced LaTeX', () => {
    expect(scan('```mermaid\npie\n  "A" : 10\n```')[0]).toMatchObject({
      kind: 'mermaid',
      source: 'pie\n  "A" : 10',
    });
    for (const language of ['math', 'latex', 'tex'])
      expect(scan(`~~~${language}\nx^2\n~~~`)[0]).toMatchObject({
        kind: 'math',
        source: 'x^2',
        display: true,
      });
  });

  it('waits for closing fences and leaves ordinary code examples alone', () => {
    expect(scan('```mermaid\nflowchart TB\n  A --> B')).toEqual([]);
    expect(scan('```sh\necho "$x$"\nflowchart TB\n  A --> B\n```')).toEqual([]);
    expect(scan('`$x$` and \\$5 or $10')).toEqual([]);
    expect(scan('``$x$`` and `$y$`')).toEqual([]);
    expect(scan('```sh title=example\necho "$x$"\n```')).toEqual([]);
  });

  it('recognises display equations with indentation and preserves the source TeX', () => {
    const source = 'J\\ddot e+(b+K_D)\\ddot e+K_P\\dot e+K_Ie=0.';
    expect(scan(`  $$\n  ${source}\n  $$`)[0]).toMatchObject({
      kind: 'math',
      source,
      display: true,
      start: { row: 0, col: 0 },
      end: { row: 2, col: 3 },
    });
    expect(scan('\\[\na^2+b^2=c^2\n\\]')[0]?.source).toBe('a^2+b^2=c^2');
    expect(scan('  $$a^2+\n  b^2=c^2$$')[0]?.source).toBe('a^2+\nb^2=c^2');
    expect(scan('$$\nx^2')).toEqual([]);
    expect(scan('\\[\nx_{i,12}\n\nThen use x^2.').map(({ rawSource }) => rawSource)).toEqual([
      'x^2',
    ]);
  });

  it('locates inline maths precisely and leaves currency untouched', () => {
    const blocks = scan('cost $5 or $10; then $K_{P}$ and \\(x^2\\)');
    expect(blocks.map((block) => block.source)).toEqual(['K_{P}', 'x^2']);
    expect(blocks.map((block) => block.rawSource)).toEqual(['$K_{P}$', '\\(x^2\\)']);
    expect(blocks[0]).toMatchObject({
      start: { row: 0, col: 21 },
      end: { row: 0, col: 27 },
      display: false,
    });
  });

  it('leaves shell path expansions literal alongside real equations', () => {
    const blocks = scan('export PATH="$HOME/.nvm/bin:$PATH" then $a/b$');
    expect(blocks.map((block) => block.source)).toEqual(['a/b']);
  });

  it('typesets undelimited Codex notation and retains the exact source cells', () => {
    const cases: [string, string[]][] = [
      [
        'Let z∈ℝ¹⁶ be the message, xᵢ the image, and t∈{1,…,7} the index.',
        ['z∈ℝ¹⁶', 'xᵢ', 't∈{1,…,7}'],
      ],
      ['vᵢ=C_{θ}(xᵢ)∈ℝ⁶⁴,   g=G_{ϕ}(z)∈ℝ⁶⁴.', ['vᵢ=C_{θ}(xᵢ)∈ℝ⁶⁴', 'g=G_{ϕ}(z)∈ℝ⁶⁴']],
      ['sᵢ=M_{ψ}([ vᵢ, g, vᵢ⊙ g ])∈ℝ.', ['sᵢ=M_{ψ}([ vᵢ, g, vᵢ⊙ g ])∈ℝ']],
      [
        'Here G_{ϕ} has widths 16→64→64, and M_{ψ} has widths 192→64→1.',
        ['G_{ϕ}', '16→64→64', 'M_{ψ}', '192→64→1'],
      ],
    ];
    for (const [line, sources] of cases) {
      const blocks = scan(line);
      expect(blocks.map((block) => block.rawSource)).toEqual(sources);
      for (const block of blocks) {
        expect(line.slice(block.start.col, block.end.col + 1)).toBe(block.rawSource);
        expect(renderMathHtml(block.source, block.display)).not.toContain('katex-error');
      }
    }
    expect(scan('t∈{1,…,7}')[0]?.source).toBe('t∈\\{1,…,7\\}');
    expect(scan('For −1 ≤ x_i^2 ≤ 1, continue.')[0]?.source).toBe('−1 ≤ x_i^2 ≤ 1');
  });

  it('keeps code, paths, menu labels, and ordinary prose literal around Unicode maths', () => {
    const blocks = scan(
      [
        '`vᵢ` and $x²$ then x².',
        '~~~txt',
        'z∈ℝ¹⁶',
        '~~~',
        'Settings → Appearance · 64-dimensional features …',
        'https://example.com/x² and ./x².ts and file₁ and snake_xᵢ',
        'unfinished z∈{1,2',
      ].join('\n'),
    );
    expect(blocks.map((block) => block.rawSource)).toEqual(['$x²$', 'x²']);
  });

  it('keeps a signed norm and its scripts in one inline formula', () => {
    const blocks = scan('sᵢ=-‖ uᵢ-z‖₂². For dᵢ=‖ uᵢ-z‖₂² compare dₜ-dⱼ.');
    expect(blocks.map((block) => block.rawSource)).toEqual([
      'sᵢ=-‖ uᵢ-z‖₂²',
      'dᵢ=‖ uᵢ-z‖₂²',
      'dₜ-dⱼ',
    ]);
    expect(blocks[0]?.source).toContain('\\rVert_{2}^{2}');
    expect(scan('dᵢ=‖uᵢ-z')).toEqual([]);
  });

  it.each(['||', '‖', '∥'])('typesets a gradient norm written with %s bars', (bar) => {
    const formula = `${bar}∇_{θ} L_S(θ) ${bar}²`;
    const blocks = scan(`Compare ${formula} with the baseline.`);
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual([formula]);
    expect(blocks[0]?.source).toMatch(/\\lVert.*\\nabla_\{θ\}.*L_S\(θ\).*\\rVert\^\{2\}/);
    const markup = renderMathHtml(blocks[0]!.source, false);
    expect(markup).not.toContain('katex-error');
    expect(markup.match(/class="msupsub"/g)).toHaveLength(3);
    expect(scan('test -f file || echo missing || exit 1')).toEqual([]);
  });

  it('keeps a Codex power law and kernel definition intact in inline maths', () => {
    const powerLaw = 'pₖ=Ck^{-a}';
    const kernel = 'K_{θ}(x,xᵢ) = ∇_{θ} f(x)^{⊤} ∇_{θ} f(xᵢ)';
    const blocks = scan(`${powerLaw},   α > 1.\nwhere\n${kernel}.`);
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual([powerLaw, 'α > 1', kernel]);
    expect(blocks[2]?.source).toContain('^{\\top }');
    expect(blocks[2]?.source).toContain('\\nabla_{θ}');
    for (const { source, display } of blocks)
      expect(renderMathHtml(source, display)).not.toContain('katex-error');
  });

  it('typesets whole Codex equations with transposes, named functions and vector separators', () => {
    const equation = 'sᵢ=w^{⊤}ReLU(W[ vᵢ; g; vᵢ⊙ g ]+b)+c';
    const symbols = 'g₁₂v_{i,12}';
    const bias = '+b₂∈ℝ⁶⁴';
    const biasedVector = 'g=ReLU(Wv+b₂)∈ℝ⁶⁴';
    const blocks = scan(
      `${equation}.\nThe product is ${symbols}.\nUse ${bias} here.\n${biasedVector}.`,
    );
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual([
      equation,
      symbols,
      bias,
      biasedVector,
    ]);
    expect(blocks[0]?.source).toContain('w^{\\top }\\operatorname{ReLU}');
    for (const { source, display } of blocks) {
      expect(renderMathHtml(source, display)).not.toContain('katex-error');
      expect(renderMathHtml(source, display)).toContain('msupsub');
    }
  });

  it('preserves balanced braced scripts and recognises common transpose spellings', () => {
    const formulas = [
      'x_{i,j}^{n_{k}+1}',
      'w^{\\top}',
      'w^⊤',
      'wᵀ',
      'w^\\top',
      'v_{(i+1),12}',
      'w^{T}',
      'x^2',
    ];
    const blocks = scan(`Use ${formulas.join(', ')} in prose.`);
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual(formulas);
    expect(blocks.slice(1, 4).map(({ source }) => source)).toEqual(Array(3).fill('w^{\\top}'));
    for (const { source, display } of blocks)
      expect(renderMathHtml(source, display)).not.toContain('katex-error');
    expect(scan('x_{i,12 and prefix_{value}')).toEqual([]);
  });

  it('retains the signed time index inside a braced subscript', () => {
    const source = 'Iₜ(x) = C_{θₜ}(x)-C_{θₜ₊₁}(x)';
    const [block, extra] = scan(source);
    expect(extra).toBeUndefined();
    expect(block?.rawSource).toBe(source);
    expect(block?.source).toContain('C_{θ_{t+1}}(x)');
    expect(renderMathHtml(block!.source, false)).not.toContain('katex-error');
  });

  it('normalises modifier letters and digits from the separate Unicode ranges', () => {
    for (const [source, tex] of [
      ['x⁽ⁿ⁺¹⁾', 'x^{(n+1)}'],
      ['g₁₂', 'g_{12}'],
      ['xᵦᵧⱼ', 'x_{βγj}'],
      ['xᴬʰᶻ', 'x^{Ahz}'],
      ['xᵀ³', 'x^{\\top 3}'],
      ['x𞀰𞁑', 'x^{а}_{а}'],
    ]) {
      expect(matchUnicodeMathAt(source!, 0)).toMatchObject({ tex, length: source!.length });
      expect(renderMathHtml(tex!, false)).not.toContain('katex-error');
    }
    expect(scan('20ª edición; Brand™')).toEqual([]);
  });

  it('reconstructs a boxed derivative with a two-cell fraction bar', () => {
    const line = '    Iₜ(x)=──B_{θₜ}(x)   ';
    const bar = line.indexOf('──');
    const width = 32;
    const frameRow = (text: string) => `  │${text.padEnd(width)}│`;
    const rows = [
      `  ┌${'─'.repeat(width)}┐`,
      frameRow(' '.repeat(bar) + 'd'),
      frameRow(line),
      frameRow(' '.repeat(bar) + 'dt'),
      `  └${'─'.repeat(width)}┘`,
    ];
    const [block, extra] = scan(['Or, in continuous time,', '', ...rows].join('\n'));
    expect(extra).toBeUndefined();
    expect(block).toMatchObject({
      rawSource: rows.join('\n'),
      source: '\\boxed{I_{t}(x)=\\frac{d}{dt}B_{θ_{t}}(x)}',
      display: true,
    });
    expect(renderMathHtml(block!.source, true)).toContain('mfrac');
    expect(scan([...rows.slice(0, -1), ''].join('\n')).some(({ display }) => display)).toBe(false);
  });

  it('renders a boxed reward equation and complete objectives with mixed script notation', () => {
    const reward = 'rₜ₊₁ = C(pₜ,h_{≤ t+1}) - C(pₜ₊₁,h_{≤ t+1})';
    const rows = [
      `┌${'─'.repeat(reward.length + 2)}┐`,
      `│ ${reward} │`,
      `└${'─'.repeat(reward.length + 2)}┘`,
    ];
    const ours = 'Rₜᵒᵘʳˢ = L(θₜ;Qₜ) - L(θₜ₊₁;Qₜ)';
    const reference = 'Rₜ ^{Schmidhuber} = L(θₜ;ℋ) - L(θₜ₊₁;ℋ)';
    const set = 'ℋ={S₁,S₂,…,Sₜ}';
    const blocks = scan([...rows, '', ours, reference, set + '.'].join('\n'));
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual([
      rows.join('\n'),
      ours,
      reference,
      set,
    ]);
    expect(blocks[0]?.source).toMatch(/^\\boxed\{r_\{t\+1\}/);
    expect(blocks[1]?.source).toContain('R_{t}^{ours}');
    expect(blocks[2]?.source).toContain('R_{t} ^{Schmidhuber}');
    for (const { source, display } of blocks)
      expect(renderMathHtml(source, display)).not.toContain('katex-error');
  });

  it('keeps ASCII operators between Unicode operands across whitespace', () => {
    const expression = 'xᵢ - yⱼ + zₖ / wₗ = ϰₘ';
    const [block, extra] = scan(`The equation ${expression} is valid.`);
    expect(extra).toBeUndefined();
    expect(block?.rawSource).toBe(expression);
    expect(block?.source).toBe('x_{i} - y_{j} + z_{k} / w_{l} = ϰ_{m}');
    expect(scan('xᵢ - install dependencies').map(({ rawSource }) => rawSource)).toEqual([]);
  });

  it('renders an absolute value with a spaced product and a floor in its subscript', () => {
    const expression = 'rᵢ=|∇ _{θ} Lᵢ^⊤ Pₜ (θ _{⌊ t/2⌋}-θₜ )|';
    const blocks = scan(`Use the historical-alignment reward:\n\n${expression}.\n\nContinue.`);
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual([expression]);
    expect(blocks[0]?.source).toContain('L_{i}^{\\top} P_{t} (θ _{\\lfloor');
    expect(blocks[0]?.source).toContain('\\rfloor }-θ_{t}');
    expect(renderMathHtml(blocks[0]!.source, false)).not.toContain('katex-error');
    expect(scan('Use xᵢ (some context).').map(({ rawSource }) => rawSource)).toEqual(['xᵢ']);
  });

  it.each([
    ['f′(x) = x²', 'f^{\\prime}(x) = x^{2}'],
    ['f″(x) = 2', 'f^{\\prime\\prime}(x) = 2'],
    ['ẋ = v', '\\dot{x} = v'],
    ['ẋ = v', '\\dot{x} = v'],
    ['ẍ = a', '\\ddot{x} = a'],
    ['v⃗ = a', '\\vec{v} = a'],
    ['x̂ = μ', '\\hat{x} = μ'],
    ['x̄ = μ', '\\bar{x} = μ'],
    ['A† A = I', 'A^{\\dagger} A = I'],
    ['√(x²+y²)', '\\sqrt{x^{2}+y^{2}}'],
    ['∛(x)', '\\sqrt[3]{x}'],
    ['∜x', '\\sqrt[4]{x}'],
    ['|x| ≤ 1', '\\lvert x\\rvert ≤ 1'],
    ['| x | ≤ 1', '\\lvert  x \\rvert ≤ 1'],
    ['|x|', '\\lvert x\\rvert'],
    ['⌊x⌋ + ⌈x⌉', '\\lfloor x\\rfloor + \\lceil x\\rceil'],
    ['∀x∈ℝ: x² ≥ 0', '\\forall x∈ℝ\\colon  x^{2} ≥ 0'],
    ['∃x∈ℝ', '\\exists x∈ℝ'],
    ['p ∧ ¬q', 'p \\land  \\neg q'],
    ['A ⇔ B', 'A \\Leftrightarrow  B'],
    ['∅ ⊂ A', '\\emptyset  ⊂ A'],
    ['A ⊗ B', 'A \\otimes  B'],
    ['A ⊕ B', 'A \\oplus  B'],
    ['x ⋅ y', 'x \\cdot  y'],
    ['A⊥B', 'A\\perp B'],
    ['a ∣ b', 'a \\mid  b'],
    ['x ≡ y', 'x \\equiv  y'],
    ['∮ f(x) dx', '\\oint  f(x) \\,dx'],
    ['½ + ⅓', '\\frac{1}{2} + \\frac{1}{3}'],
    ['¹⁄₂', '\\frac{1}{2}'],
    ['x²⁄₃', '\\frac{x^{2}}{3}'],
    ['2 π r', '2 π r'],
    ['αβ = γ', 'αβ = γ'],
    ['α β = γ', 'α β = γ'],
  ])('recognises and renders %s as one complete expression', (raw, tex) => {
    const [block, extra] = scan(raw);
    expect(extra).toBeUndefined();
    expect(block).toMatchObject({ rawSource: raw, source: tex });
    expect(renderMathHtml(block!.source, false)).not.toContain('katex-error');
  });

  it('keeps ambiguous shell pipes, filenames, and surrounding prose literal', () => {
    expect(scan('ls | grep file; grep -E "a|b" file')).toEqual([]);
    expect(scan('echo a |b| cat')).toEqual([]);
    expect(scan('echo a | x² | cat').some(({ rawSource }) => rawSource?.includes('|'))).toBe(false);
    expect(scan('Start with résumé, then the next file.')).toEqual([]);
    expect(scan('αυτό είναι κείμενο')).toEqual([]);
    expect(scan('Use 2 π r for the circumference.').map(({ rawSource }) => rawSource)).toEqual([
      '2 π r',
    ]);
    expect(scan('Use |x| ≤ 1 in the proof.').map(({ rawSource }) => rawSource)).toEqual([
      '|x| ≤ 1',
    ]);
  });

  it('typesets the detached limits and the following fraction in a Codex derivation', () => {
    const sum = ['L(t) = ∑ pₖ', '      k>t'];
    const integral = ['        ∞', '     ≈ C∫ x^{-a} dx', '        t'];
    const fraction = ['        C', '     =─────t^{1-a}.', '       a-1'];
    const blocks = scan([...sum, ...integral, ...fraction, 'Then compare the cases.'].join('\n'));
    expect(blocks.map(({ rawSource }) => rawSource)).toEqual(
      [sum, integral, fraction].map((rows) => rows.join('\n')),
    );
    expect(blocks.map(({ source }) => source)).toEqual([
      'L(t) = \\sum_{k>t}  p_{k}',
      '≈ C\\int_{t}^{∞}  x^{-a} \\,dx',
      '=\\frac{C}{a-1}t^{1-a}.',
    ]);
    for (const { source, display } of blocks) {
      expect(display).toBe(true);
      expect(renderMathHtml(source, display)).not.toContain('katex-error');
    }
  });

  it('joins partial derivatives and a single-letter sum limit in one stacked equation', () => {
    const baseline = 'Δ f(x) ≈ -η∑ K_{θ}(x,xᵢ)'.padEnd(32);
    const rows = [
      ' '.repeat(34) + '∂ℓᵢ',
      baseline + '──────────,',
      'i'.padStart(baseline.indexOf('∑') + 1).padEnd(32) + '∂ f(xᵢ)',
    ];
    const [block, extra] = scan([...rows, 'where'].join('\n'));
    expect(extra).toBeUndefined();
    expect(block?.rawSource).toBe(rows.join('\n'));
    expect(block?.source).toContain('\\sum_{i}');
    expect(block?.source).toContain('\\frac{\\partial ℓ_{i}}{\\partial  f(x_{i})}');
    expect(renderMathHtml(block!.source, true)).not.toContain('katex-error');
  });

  it('reconstructs both three-row loss equations, including the detached sum limit', () => {
    const probability = ['     exp(sᵢ)', 'pᵢ=────────────,   ℒ=-log pₜ.', '   ∑ⱼ₌₁⁷exp(sⱼ)'];
    const distance = [
      '                    e^{-dₜ}',
      'ℒ_{distance} =-log──────────── =log(1+  ∑  e^{ dₜ-dⱼ}).',
      '                  ∑ⱼ₌₁⁷e^{-dⱼ}         j≠ t',
    ];
    const blocks = scan([...probability, '', ...distance].join('\n'));
    expect(blocks.map((block) => block.rawSource)).toEqual([
      probability.join('\n'),
      distance.join('\n'),
    ]);
    expect(blocks.map((block) => block.display)).toEqual([true, true]);
    expect(blocks[0]!.source).toContain('\\frac{\\exp (s_{i})}{\\sum_{j=1}^{7} \\exp (s_{j})}');
    expect(blocks[0]!.source).toContain('ℒ=-\\log  p_{t}.');
    expect(blocks[1]!.source).toContain('\\frac{e^{-d_{t}}}{\\sum_{j=1}^{7} e^{-d_{j}}}');
    expect(blocks[1]!.source).toContain('\\sum_{j≠ t}');
    for (const block of blocks) {
      const html = renderMathHtml(block.source, true);
      expect(html).toContain('mfrac');
      expect(html).not.toContain('katex-error');
    }
  });

  it('declines a stacked preview when a row has unrelated cells or is incomplete', () => {
    const rows = ['    x²', 'y = ────', '     k'];
    expect(scan(rows.join('\n'))[0]?.display).toBe(true);
    for (const lines of [
      rows.slice(0, 2),
      ['1', '─'.repeat(72), '2'],
      ['prose x²', ...rows.slice(1)],
      [...rows.slice(0, 2), '     k   j≠t'],
      [rows[0], rows[1] + '───  ───', rows[2]],
      ['```text', ...rows, '```'],
    ])
      expect(scan(lines.join('\n')).some((block) => block.display)).toBe(false);
  });

  it('joins soft-wrapped TeX without inserting whitespace', () => {
    const buffer = bufferWithLines(
      [{ text: '$$abcdefgh' }, { text: 'ijk$$', isWrapped: true }],
      10,
    );
    expect(terminalRichBlocks(buffer, 10, 0, 2)[0]).toMatchObject({
      source: 'abcdefghijk',
      start: { row: 0, col: 0 },
      end: { row: 1, col: 4 },
    });
  });

  it('does not cover adjacent prose with a multiline inline equation', () => {
    const buffer = bufferWithLines(
      [{ text: 'text $abcd' }, { text: 'ef$ after', isWrapped: true }],
      10,
    );
    expect(terminalRichBlocks(buffer, 10, 0, 2)).toEqual([]);
  });

  it('recovers partially visible blocks but excludes blocks outside the viewport', () => {
    const text = '$$\nx^2\n$$\nprose\n$$y$$';
    expect(scan(text, 1, 1).map((block) => block.source)).toEqual(['x^2']);
    expect(scan(text, 3, 1)).toEqual([]);
  });

  it('bounds reads independently of scrollback length and caps dense inline maths', () => {
    const buffer = bufferWithLines(
      Array.from({ length: 20_000 }, () => ({ text: 'ordinary output' })),
      80,
    );
    const getLine = vi.spyOn(buffer, 'getLine');
    expect(terminalRichBlocks(buffer, 80, 10_000, 24)).toEqual([]);
    expect(getLine.mock.calls.length).toBeLessThan(1000);
    expect(scan(Array(60).fill('$x$').join(' '))).toHaveLength(25);
    expect(scan(Array(60).fill('$x$').join('\n'), 0, 60)).toHaveLength(32);
  });

  it('reserves scan capacity for the viewport on a wide, densely filled terminal', () => {
    const rows = Array.from({ length: 200 }, () => ({ text: 'x'.repeat(500) }));
    rows[128] = { text: '$$x^2$$' };
    expect(terminalRichBlocks(bufferWithLines(rows, 500), 500, 128, 24)[0]?.source).toBe('x^2');
  });
});
