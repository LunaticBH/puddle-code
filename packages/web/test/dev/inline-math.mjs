/* global window, document, getComputedStyle, navigator -- browser fixtures */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
const browser = await chromium.launch();
try {
  const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5174/';
  for (const surface of ['terminal', 'ripple']) {
    const page = await browser.newPage({
      viewport: { width: 1300, height: 1000 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(
      new URL(
        surface === 'terminal'
          ? '/e2e/fixtures/ripple.html?live'
          : '/e2e/fixtures/ripple.html?live&ripple',
        base,
      ).href,
    );
    await page.waitForFunction(() => window.rippleFixture?.messages.some((m) => m.t === 'attach'));
    await page.evaluate(() =>
      window.rippleFixture.output(
        '\x1b[?1000h\x1b[?1006hBefore $E=mc^2$ and \\( x^2 \\) after.\r\nLet t∈{1,…,7} be the index.\r\n',
      ),
    );
    const selector =
      surface === 'terminal'
        ? '[data-terminal-rich-block].inline-math-toggle'
        : '.ripple [data-ripple-rich].inline-math-toggle';
    const formula = page.locator(selector).first();
    await formula.locator('.katex').waitFor();
    assert.equal(
      await formula.getAttribute('aria-pressed'),
      'false',
      `${surface} defaults to preview`,
    );
    assert.equal(await formula.locator('button, svg').count(), 0, 'no overlaid eye/code control');
    assert.equal(
      await formula.evaluate((element) => getComputedStyle(element).borderBottomStyle),
      'dotted',
    );
    const inputs = () =>
      page.evaluate(() => window.rippleFixture.messages.filter((m) => m.t === 'stdin').length);
    const before = await inputs();
    await formula.click();
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true',
      selector,
    );
    assert.equal(await formula.innerText(), '$E=mc^2$');
    if (surface === 'terminal') assert.equal(await formula.getAttribute('data-rendered'), 'false');
    else assert.equal(await formula.locator('.katex:visible').count(), 0);
    await formula.focus();
    await page.keyboard.press('Enter');
    await formula.locator('.katex:visible').waitFor();
    const parenthesised = page.locator(selector).nth(1);
    await parenthesised.locator('.katex:visible').waitFor();
    await parenthesised.click();
    assert.equal(await parenthesised.innerText(), '\\( x^2 \\)');
    assert.equal(await formula.getAttribute('aria-pressed'), 'false');
    const unicode = page.locator(selector).nth(2);
    await unicode.locator('.katex:visible').waitFor();
    assert.match(await unicode.innerText(), /\{/);
    await unicode.click();
    assert.equal(await unicode.innerText(), 't∈{1,…,7}');
    await formula.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true',
      selector,
    );
    // Selecting source is a browser action and must not flip back or reach the CLI.
    await formula.scrollIntoViewIfNeeded();
    const rect = await formula.boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width - 2, rect.y + rect.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.equal(await formula.getAttribute('aria-pressed'), 'true');
    assert.ok(
      await page.evaluate(() => window.getSelection().toString().length > 0),
      `${surface} source is selectable`,
    );
    const selected = await page.evaluate(() => window.getSelection().toString());
    await page.keyboard.press('ControlOrMeta+c');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), selected);
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await formula.click();
    await formula.locator('.katex:visible').waitFor();
    await page.evaluate(() =>
      window.rippleFixture.output(
        [
          'sᵢ=-‖ uᵢ-z‖₂².',
          '     exp(sᵢ)',
          'pᵢ=────────────,   ℒ=-log pₜ.',
          '   ∑ⱼ₌₁⁷exp(sⱼ)',
          '',
          '                    e^{-dₜ}',
          'ℒ_{distance} =-log──────────── =log(1+  ∑  e^{ dₜ-dⱼ}).',
          '                  ∑ⱼ₌₁⁷e^{-dⱼ}         j≠ t',
          '',
        ].join('\r\n'),
      ),
    );
    const norm = page.locator(selector).nth(3);
    await norm.locator('.katex:visible').waitFor();
    await norm.click();
    assert.equal(await norm.innerText(), 'sᵢ=-‖ uᵢ-z‖₂²');
    const displays = page.locator(
      surface === 'terminal'
        ? '[data-terminal-rich-block="math"]:not(.inline-math-toggle)'
        : '.ripple .ripple-rich-display[data-ripple-rich="math"]',
    );
    await displays.nth(1).locator('.mfrac:visible').waitFor();
    assert.equal(await displays.locator('.mfrac:visible').count(), 2);
    assert.match(
      await displays.nth(1).locator('[role="math"]').getAttribute('aria-label'),
      /\\sum_\{j≠ t\}/,
    );
    const equation = 'sᵢ=w^{⊤}ReLU(W[ vᵢ; g; vᵢ⊙ g ]+b)+c';
    const product = 'g₁₂v_{i,12}';
    const bias = '+b₂∈ℝ⁶⁴';
    const alignment = 'rᵢ=|∇ _{θ} Lᵢ^⊤ Pₜ (θ _{⌊ t/2⌋}-θₜ )|';
    await page.evaluate(
      ([equation, product, bias, alignment]) => {
        window.rippleFixture.output(
          `${equation}.\r\nThe product is ${product}.\r\nUse ${bias} here.\r\n${alignment}.\r\n`,
        );
      },
      [equation, product, bias, alignment],
    );
    for (const [source, label] of [
      [equation, /operatorname\{ReLU\}/],
      [product, /^g_\{12\}v/],
      [bias, /^\+b_\{2\}∈ℝ\^\{64\}$/],
      [alignment, /^r_\{i\}=\\lvert .*\\lfloor.*\\rvert$/],
    ]) {
      const expression = page.locator(selector).filter({
        has: page.getByRole('math', { name: label }),
      });
      await expression.locator('.katex:visible').waitFor();
      const element = await expression.elementHandle();
      await expression.click();
      assert.equal(await element.innerText(), source);
    }
    const indexed = 'Iₜ(x) = C_{θₜ}(x)-C_{θₜ₊₁}(x)';
    const objective = 'Rₜᵒᵘʳˢ = L(θₜ;Qₜ) - L(θₜ₊₁;Qₜ)';
    const reward = 'rₜ₊₁ = C(pₜ,h_{≤ t+1}) - C(pₜ₊₁,h_{≤ t+1})';
    await page.evaluate(
      ([indexed, objective, reward]) => {
        const horizontal = '─'.repeat(reward.length + 2);
        const baseline = '    Iₜ(x)=──B_{θₜ}(x)';
        const bar = baseline.indexOf('──');
        const derivativeRow = (text) => `│${text.padEnd(32)}│`;
        const derivativeBorder = '─'.repeat(32);
        window.rippleFixture.output(
          [
            indexed,
            objective,
            '',
            `┌${horizontal}┐`,
            `│ ${reward} │`,
            `└${horizontal}┘`,
            '',
            `┌${derivativeBorder}┐`,
            derivativeRow(' '.repeat(bar) + 'd'),
            derivativeRow(baseline),
            derivativeRow(' '.repeat(bar) + 'dt'),
            `└${derivativeBorder}┘`,
            '',
          ].join('\r\n'),
        );
      },
      [indexed, objective, reward],
    );
    for (const label of [/^I_\{t\}/, /^R_\{t\}\^\{ours\}/]) {
      const formula = page
        .locator(selector)
        .filter({ has: page.getByRole('math', { name: label }) });
      await formula.locator('.katex:visible').waitFor();
    }
    const rewardBlock = displays.filter({
      has: page.getByRole('math', { name: /^\\boxed\{r_\{t\+1\}/ }),
    });
    await rewardBlock.locator('.katex:visible').waitFor();
    const derivative = displays.filter({
      has: page.getByRole('math', { name: /^\\boxed\{I_\{t\}/ }),
    });
    await derivative.locator('.mfrac:visible').waitFor();
    const additional = [
      ['f′(x) = x²', /^f\^\{\\prime\}/],
      ['ẋ = v', /^\\dot\{x\}/],
      ['√(x²+y²)', /^\\sqrt\{x/],
      ['|x| ≤ 1', /^\\lvert x\\rvert/],
      ['∀x∈ℝ: x² ≥ 0', /^\\forall x∈ℝ\\colon/],
      ['A ⊗ B', /^A \\otimes/],
      ['x²⁄₃', /^\\frac\{x\^\{2\}\}\{3\}$/],
      ['αβ = γ', /^αβ = γ$/],
    ];
    await page.evaluate(
      (lines) => window.rippleFixture.output(lines.join('\r\n') + '\r\n'),
      additional.map(([source]) => source),
    );
    for (const [source, label] of additional) {
      const block = page.locator(selector).filter({ has: page.getByRole('math', { name: label }) });
      await block.locator('.katex:visible').waitFor();
      if (source === 'ẋ = v') {
        const element = await block.elementHandle();
        await block.click();
        assert.equal(await element.innerText(), source);
      }
    }
    assert.equal(await inputs(), before, 'toggle gestures do not become terminal input');
    assert.deepEqual(errors, []);
    await page.close();
  }

  console.log(
    'Terminal and Ripple inline maths default to preview, underline directly, toggle on click/keyboard and retain source selection without CLI input.',
  );
} finally {
  await browser.close();
}
