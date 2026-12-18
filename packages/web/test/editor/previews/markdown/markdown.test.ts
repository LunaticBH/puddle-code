import { describe, expect, it } from 'vitest';
import {
  chatMarkdownToHtml,
  markdownToHtml,
  terminalMarkdownToHtml,
} from '../../../../src/features/editor/previews/markdown/markdown';

describe('markdownToHtml', () => {
  it('renders headings, emphasis, and links', () => {
    const html = markdownToHtml('# Title\n\nSome *very* [linked](https://example.com) text.');
    expect(html).toContain('>Title</h1>');
    expect(html).toContain('<em>very</em>');
    expect(html).toContain('<a href="https://example.com">linked</a>');
  });

  it('renders GFM tables and fenced code', () => {
    const html = markdownToHtml('| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```');
    expect(html).toContain('<table ');
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('class="language-js"');
  });

  it('annotates rendered blocks with one-based source ranges', () => {
    const html = markdownToHtml('# First\n\nParagraph\ncontinued');
    expect(html).toContain('data-puddle-source-line="1"');
    expect(html).toContain('data-puddle-source-end-line="2"');
    expect(html).toContain('data-puddle-source-line="3"');
    expect(html).toContain('data-puddle-source-end-line="5"');
  });

  it('keeps GFM autolinks and task-list checkboxes', () => {
    expect(markdownToHtml('https://example.com')).toContain('<a href="https://example.com">');
    const task = markdownToHtml('- [x] shipped\n- [ ] pending');
    expect(task).toContain('<input type="checkbox" disabled checked>');
    expect(task).toContain('<input type="checkbox" disabled>');
  });

  it('renders GitHub footnotes with accessible, document-scoped anchors', () => {
    const html = markdownToHtml(
      'Here is a simple footnote[^1].\n\n[^1]: My reference.  \nThis is a second line.',
      'preview-a',
    );
    expect(html).toContain('href="#fn-preview-a-1"');
    expect(html).toContain('id="fn-preview-a-1"');
    expect(html).toContain('data-footnote-ref');
    expect(html).toContain('>1</a>');
    expect(html).not.toContain('>[1]</a>');
    expect(html).toContain('<br>\nThis is a second line.');
    expect(html).toContain('data-footnote-backref-idx="1"');
    expect(html).toContain('aria-label="Back to reference 1"');
  });

  it('leaves Pandoc inline footnotes as prose, matching GitHub', () => {
    const html = markdownToHtml('This is not a footnote.^[Written here.]');
    expect(html).toContain('.^[Written here.]');
    expect(html).not.toContain('class="footnote-ref"');
  });

  it('renders GFM strikethrough with one or two tildes only', () => {
    expect(markdownToHtml('~one~ and ~~two~~')).toContain('<s>one</s> and <s>two</s>');
    expect(markdownToHtml('Keep ~~~three~~~ literal.')).toContain('Keep ~~~three~~~ literal.');
    expect(markdownToHtml('Keep ~~~three~~~ literal.')).not.toContain('<s>');
    expect(markdownToHtml('~one~~')).not.toContain('<s>');
  });

  it('renders the five GitHub alert types and leaves other quotes alone', () => {
    const html = markdownToHtml(
      '> [!NOTE]\n> Note text.\n\n> [!TIP]\n> Tip text.\n\n> [!IMPORTANT]\n> Important text.\n\n> [!WARNING]\n> Warning text.\n\n> [!CAUTION]\n> Caution text.',
    );
    for (const type of ['note', 'tip', 'important', 'warning', 'caution']) {
      expect(html).toContain(`class="markdown-alert markdown-alert-${type}"`);
    }
    expect(markdownToHtml('> Ordinary quote.')).toContain('<blockquote');
    expect(markdownToHtml('> [!note]\n> Lowercase stays a quote.')).toContain('<blockquote');
  });

  it('renders double-equals highlights outside code', () => {
    expect(markdownToHtml('Read ==this part==.')).toContain('<mark>this part</mark>');
    expect(markdownToHtml('`==not this part==`')).not.toContain('<mark>');
  });

  it('marks Mermaid fences for deferred browser rendering', () => {
    const html = markdownToHtml('```mermaid\ngraph TD\n  A[<unsafe>] --> B\n```');
    expect(html).toContain('class="mermaid-diagram"');
    expect(html).toContain('data-puddle-mermaid=""');
    expect(html).toContain('A[&lt;unsafe&gt;]');
    expect(html).not.toContain('class="language-mermaid"');
  });

  it('does not treat single newlines as hard breaks (breaks: false)', () => {
    expect(markdownToHtml('one\ntwo')).not.toContain('<br');
  });

  it('typesets inline and display maths', () => {
    expect(markdownToHtml('mass $E=mc^2$ today')).toContain('class="katex"');
    expect(markdownToHtml('$$\n\\int_0^1 x\\,dx\n$$')).toContain('math math-display');
    expect(markdownToHtml('\\(a+b\\)')).toContain('class="katex"');
    expect(markdownToHtml('```math\nx^2\n```')).toContain('math math-display');
  });

  it('claims maths before the emphasis and escape rules can chew on it', () => {
    const html = markdownToHtml('$a_1 + b_2$');
    expect(html).not.toContain('<em>');
    expect(html).toContain('aria-label="a_1 + b_2"');
  });

  it('leaves maths inside code spans and fences as text', () => {
    expect(markdownToHtml('`$x$`')).not.toContain('class="katex"');
    expect(markdownToHtml('```\n$x$\n```')).not.toContain('class="katex"');
  });

  it('leaves prose dollars alone', () => {
    expect(markdownToHtml('it costs $5 or $10 today')).not.toContain('class="katex"');
  });

  it('keeps macros within one document', () => {
    // `\gdef` in a preamble expression holds for the rest of the file...
    expect(markdownToHtml('$\\gdef\\pud{\\alpha}$ then $\\pud$')).not.toContain('var(--danger)');
    // ...and never leaks into the next one (undefined macros print in the
    // error colour).
    expect(markdownToHtml('$\\pud$')).toContain('var(--danger)');
  });

  it('passes raw HTML through for the sanitiser to handle', () => {
    // Sanitisation is DOMPurify's job in FilePreview (needs a browser DOM);
    // the parser itself must not be relied on to strip anything.
    expect(markdownToHtml('hello <script>alert(1)</script>')).toContain('<script>');
  });
});

describe('chatMarkdownToHtml (chat-mode C9)', () => {
  it('escapes raw HTML, including script and SVG, instead of passing it on', () => {
    const html = chatMarkdownToHtml(
      'hello <script>alert(1)</script>\n\n<svg onload="alert(1)"><circle r="4"/></svg>\n\n<b>bold</b>',
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;svg onload=&quot;alert(1)&quot;&gt;');
  });

  it('renders no images', () => {
    const html = chatMarkdownToHtml('![chart](https://example.com/chart.png)\n\n![x](data:a)');
    expect(html).not.toContain('<img');
  });

  it('links only http and https targets', () => {
    for (const source of [
      '[run](javascript:alert(1))',
      '[run](JAVASCRIPT:alert(1))',
      '<javascript:alert(1)>',
      '[data](data:text/html,hi)',
      '[file](file:///etc/hosts)',
      '[relative](./notes.md)',
      '[mail](mailto:someone@example.com)',
      'someone@example.com',
    ]) {
      const html = chatMarkdownToHtml(source);
      expect(html, source).not.toContain('<a ');
    }
    expect(chatMarkdownToHtml('[site](https://example.com/a)')).toContain(
      '<a href="https://example.com/a">site</a>',
    );
    expect(chatMarkdownToHtml('[site](http://example.com/)')).toContain(
      '<a href="http://example.com/">',
    );
  });

  it('links bare URLs', () => {
    expect(chatMarkdownToHtml('See https://example.com/page for more.')).toContain(
      '<a href="https://example.com/page">https://example.com/page</a>',
    );
  });

  it('typesets maths and marks Mermaid fences for the browser', () => {
    expect(chatMarkdownToHtml('mass $E=mc^2$ today')).toContain('class="katex"');
    expect(chatMarkdownToHtml('$$\nx^2\n$$')).toContain('math math-display');
    const mermaid = chatMarkdownToHtml('```mermaid\ngraph TD\n  A[<unsafe>] --> B\n```');
    expect(mermaid).toContain('data-puddle-mermaid=""');
    expect(mermaid).toContain('A[&lt;unsafe&gt;]');
  });

  it('keeps tables, task lists and fenced code, without editor source anchors', () => {
    const html = chatMarkdownToHtml(
      '| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n\n```ts\nconst x = 1;\n```',
    );
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('<input type="checkbox" disabled checked>');
    expect(html).toContain('class="language-ts"');
    expect(html).not.toContain('data-puddle-source-line');
  });

  it('scopes footnote anchors to the message', () => {
    const html = chatMarkdownToHtml('Claim[^1].\n\n[^1]: Source.', 'msg-1');
    expect(html).toContain('href="#fn-msg-1-1"');
  });

  it('leaves the editor and terminal policies as they were', () => {
    expect(markdownToHtml('<b>x</b>')).toContain('<b>x</b>');
    expect(terminalMarkdownToHtml('see https://example.com')).not.toContain('<a ');
    expect(markdownToHtml('![x](https://example.com/a.png)')).toContain('<img');
  });
});

describe('links to past chats in chat Markdown (memory and history M10c)', () => {
  const P = '0000000001';
  const U = '0b5e7c1a-3f2d-4e6a-9b8c-7d6e5f4a3b2c';
  const V = '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5';
  const CHAT = `puddle://chat/${P}/claude-code/ref-1?m=${U}`;
  const ARCHIVE = `puddle://archive/${P}/${U}`;
  const links = (text: string) => chatMarkdownToHtml(text, undefined, { links: true });
  const anchor = (href: string, label = href) => `<a data-puddle-link="${href}">${label}</a>`;
  /** What markdown-it's own escape gives for text. */
  const escaped = (text: string) =>
    text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

  const valid: [string, string, string][] = [
    [`See ${CHAT}.`, CHAT, `${anchor(CHAT)}.`],
    [`${ARCHIVE}?m=3.`, `${ARCHIVE}?m=3`, `${anchor(`${ARCHIVE}?m=3`)}.`],
    [`${ARCHIVE}?m=3: that one`, `${ARCHIVE}?m=3`, `${anchor(`${ARCHIVE}?m=3`)}: that one`],
    [`(${ARCHIVE})`, ARCHIVE, `(${anchor(ARCHIVE)})`],
    [`"${ARCHIVE}"`, ARCHIVE, `&quot;${anchor(ARCHIVE)}&quot;`],
    [`${ARCHIVE}, then`, ARCHIVE, `${anchor(ARCHIVE)}, then`],
    [`${CHAT.replace(U, V)}?`, CHAT.replace(U, V), `${anchor(CHAT.replace(U, V))}?`],
    [`${CHAT.replace(U, V)}!`, CHAT.replace(U, V), `${anchor(CHAT.replace(U, V))}!`],
    [
      `puddle://chat/${P}/claude-code/notes.com?m=${V}`,
      `puddle://chat/${P}/claude-code/notes.com?m=${V}`,
      anchor(`puddle://chat/${P}/claude-code/notes.com?m=${V}`),
    ],
    [
      `puddle://chat/${P}/claude-code/ref_with_under.scores?m=${V}`,
      `puddle://chat/${P}/claude-code/ref_with_under.scores?m=${V}`,
      anchor(`puddle://chat/${P}/claude-code/ref_with_under.scores?m=${V}`),
    ],
  ];

  const refused = [
    `${ARCHIVE}%41?m=3`,
    `${ARCHIVE}#x`,
    `${ARCHIVE}?m=3&n=1`,
    `${ARCHIVE}/`,
    `${ARCHIVE}-`,
    `${ARCHIVE}?m=0`,
    `puddle://archive/${P}/${U.toUpperCase()}`,
    `xpuddle://archive/${P}/${U}`,
    `a/${ARCHIVE}`,
    `x_${ARCHIVE}`,
    `x:${ARCHIVE}`,
    `PUDDLE://archive/${P}/${U}`,
    'puddle://00000000-0000-4000-8000-0000000000c1/src/a.ts',
    `puddle://chat/${P}/claude-code/x%notes.com?m=${V}`,
    `puddle://chat/${P}/claude-code/x%https://evil.example/a`,
    `[label](puddle://chat/${P}/claude-code/../x?m=${U})`,
    `<${ARCHIVE}%41>`,
  ];

  const everyOutput = () => [
    ...valid.map(([source]) => links(source)),
    ...refused.map((source) => links(source)),
    links(`<${CHAT}>`),
    links(`[label](${CHAT})`),
  ];

  it('makes each valid link an anchor with no href, the punctuation outside it', () => {
    for (const [source, , expected] of valid) {
      const html = links(source);
      expect(html, source).toContain(expected);
      expect(html, source).not.toContain('href=');
    }
  });

  it('takes an autolink and a labelled link with the href as the value, never the label', () => {
    expect(links(`<${CHAT}>`)).toContain(anchor(CHAT));
    expect(links(`[label](${CHAT})`)).toContain(anchor(CHAT, 'label'));
    expect(links(`[${ARCHIVE}](${CHAT})`)).toContain(anchor(CHAT, ARCHIVE));
  });

  it('keeps every refused form as its literal text, with no link of any kind', () => {
    for (const source of refused) {
      const html = links(source);
      expect(html, source).not.toContain('data-puddle-link');
      expect(html, source).not.toContain('<a ');
      expect(html, source).toContain(escaped(source));
    }
  });

  it('never makes an http link out of a link, nor a puddle href', () => {
    for (const html of everyOutput()) {
      expect(html).not.toContain('http://chat');
      expect(html).not.toContain('href="puddle');
      expect(html).not.toMatch(/href="[^"]*notes\.com/);
      expect(html).not.toContain('href="https://evil.example');
    }
  });

  it('keeps code spans and fences as code', () => {
    const span = links(`\`${CHAT}\``);
    expect(span).toContain(`<code>${CHAT}</code>`);
    expect(span).not.toContain('data-puddle-link');
    const fence = links(`\`\`\`\n${CHAT}\n\`\`\``);
    expect(fence).toContain(`<pre><code>${CHAT}\n</code></pre>`);
    expect(fence).not.toContain('data-puddle-link');
  });

  it('links inside bold, once', () => {
    expect(links(`**${ARCHIVE}**`)).toContain(`<strong>${anchor(ARCHIVE)}</strong>`);
  });

  it('shows plain text with the label and the link, and an autolink once', () => {
    for (const render of [
      (text: string) => chatMarkdownToHtml(text, undefined, { links: false }),
      (text: string) => chatMarkdownToHtml(text),
      (text: string) => chatMarkdownToHtml(text, undefined, { plain: true, links: true }),
    ]) {
      const labelled = render(`[label](${CHAT})`);
      expect(labelled).toContain(`label (${CHAT})`);
      expect(labelled).not.toContain('<a');
      const auto = render(`<${CHAT}>`);
      expect(auto).toContain(`<p>${CHAT}</p>`);
      const bare = render(`See ${CHAT}.`);
      expect(bare).toContain(`<p>See ${CHAT}.</p>`);
    }
  });

  it('shows a label written with an escape once, under plain', () => {
    const html = chatMarkdownToHtml(
      `[puddle://chat/${P}/claude\\-code/ref-1?m=${U}](${CHAT})`,
      undefined,
      { plain: true },
    );
    expect(html).toContain(`<p>${CHAT}</p>`);
  });

  it('gives no other policy a past-chat link, and leaves the editor as it was', () => {
    for (const source of [`[x](${CHAT})`, `<${CHAT}>`, `See ${CHAT}.`]) {
      const terminal = terminalMarkdownToHtml(source);
      expect(terminal, source).not.toContain('data-puddle-link');
      expect(terminal, source).not.toContain('<a ');
      expect(markdownToHtml(source), source).not.toContain('data-puddle-link');
    }
    expect(markdownToHtml(`[x](${CHAT})`)).toContain(`<a href="${CHAT}">x</a>`);
    expect(markdownToHtml(`<${CHAT}>`)).toContain(`<a href="${CHAT}">${CHAT}</a>`);
    expect(markdownToHtml(`see ${CHAT}`)).toContain(`see ${CHAT}</p>`);
  });

  it('renders an http link as before, with links on', () => {
    expect(links('[site](https://example.com/a)')).toContain(
      '<a href="https://example.com/a">site</a>',
    );
    expect(links('See https://example.com/page for more.')).toContain(
      '<a href="https://example.com/page">https://example.com/page</a>',
    );
  });

  describe('a long paragraph with no white space (M10c review)', () => {
    /** 50 KB of `unit` repeated, as a pasted token, data URI, minified JSON or log line. */
    const paragraph = (unit: string, size = 50_000) =>
      unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    const shapes: [string, string][] = [
      ['base64', paragraph('Ab+c/d=')],
      ['minified JSON', paragraph('{"key":[1,2,{"x":-3}],"y":"z_w"},')],
      ['dashes', paragraph('a-')],
      ['glued http links', paragraph('https://e.com/a,')],
      ['a glued past-chat run', `${CHAT}%${paragraph('Ab+c/d=')}`],
    ];
    /**
     * Each render is far faster than this. Before the review fix the wrapper
     * scanned the whole paragraph at every inline terminator, and 50 KB of
     * base64 took seconds. The bound leaves room for a slow, busy machine.
     */
    const BUDGET_MS = 250;
    const timed = (render: () => string) => {
      const started = performance.now();
      const html = render();
      return { html, ms: performance.now() - started };
    };

    it('renders each shape as the policy without links does, within the budget', () => {
      // A warm parser: the first render builds it.
      links('warm');
      for (const [name, text] of shapes) {
        for (const options of [{ links: true }, { links: false }, { plain: true }]) {
          const { html, ms } = timed(() => chatMarkdownToHtml(text, undefined, options));
          expect(ms, `${name} ${JSON.stringify(options)}`).toBeLessThan(BUDGET_MS);
          expect(html, name).not.toContain('data-puddle-link');
          if (name !== 'glued http links') expect(html, name).toBe(terminalMarkdownToHtml(text));
        }
      }
    });

    it('refuses an http link glued to a past-chat run only as far as such a run reaches', () => {
      // The finder reads at most 513 characters of a run from its scheme.
      const near = `${CHAT}%${'x'.repeat(400)},https://e.com/a`;
      expect(links(near)).not.toContain('<a ');
      const far = `${CHAT}%${'x'.repeat(600)},https://e.com/a`;
      expect(links(far)).toContain('<a href="https://e.com/a">https://e.com/a</a>');
      expect(links(far)).not.toContain('data-puddle-link');
    });

    it('re-renders a reply growing to 50 KB within the budget at every chunk', () => {
      links('warm');
      const text = paragraph('Ab+c/d=');
      for (let end = 2_000; end <= text.length; end += 2_000) {
        const { ms } = timed(() => links(text.slice(0, end)));
        expect(ms, `at ${end} characters`).toBeLessThan(BUDGET_MS);
      }
    });
  });
});
