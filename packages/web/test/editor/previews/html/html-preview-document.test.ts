import { describe, expect, it } from 'vitest';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import {
  CHAT_HTML_CSP,
  CHAT_HTML_HEIGHT,
  chatHtmlDocument,
} from '../../../../src/features/editor/previews/html/html-preview-document';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

function child(node: Node, name: string): Element {
  const found = ('childNodes' in node ? node.childNodes : []).find(
    (candidate): candidate is Element => isElement(candidate) && candidate.tagName === name,
  );
  if (!found) throw new Error(`no ${name}`);
  return found;
}

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

function allElements(node: Node): Element[] {
  const children = 'childNodes' in node ? node.childNodes : [];
  const own = isElement(node) ? [node] : [];
  const template = isElement(node) && 'content' in node ? [node.content as Node] : [];
  return [...own, ...[...children, ...template].flatMap(allElements)];
}

/** The head's first child as the browser's parser sees it. */
function firstInHead(html: string): Node | undefined {
  const head = child(child(parse(html), 'html'), 'head');
  return head.childNodes[0];
}

const DOCUMENT_START = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy"';

const HOSTILE_SOURCES = [
  '<p>plain</p>',
  '<!doctype html><html><head><script>fetch("https://example.com")</script></head><body>x</body></html>',
  '<head><meta http-equiv="Content-Security-Policy" content="default-src *"></head>',
  '<!-- </head> --><script>1</script>',
  '</head></html><script>1</script>',
  '<base href="https://example.com/"><img src="a.png">',
  '<meta http-equiv="refresh" content="0;url=https://example.com">',
  '<plaintext>',
  '<template><script>1</script></template>',
  String.fromCharCode(0xfeff) + '<script>1</script>',
  `<title>${'x'.repeat(5000)}</title><script>1</script>`,
];

describe('the chat mode of the HTML preview document (chat-mode C19)', () => {
  it('puts the CSP meta first in head, before anything the source holds', () => {
    for (const source of HOSTILE_SOURCES) {
      const html = chatHtmlDocument(source, 'abc123');
      expect(html.startsWith(DOCUMENT_START), source).toBe(true);
      const first = firstInHead(html);
      expect(first && isElement(first) ? first.tagName : null, source).toBe('meta');
      if (first && isElement(first)) {
        expect(attribute(first, 'http-equiv')).toBe('Content-Security-Policy');
        expect(attribute(first, 'content')).toBe(CHAT_HTML_CSP);
      }
    }
  });

  it('never lets the source place an element before the policy', () => {
    for (const source of HOSTILE_SOURCES) {
      const html = chatHtmlDocument(source, 'abc123');
      const elements = allElements(parse(html)).filter(
        (element) => !['html', 'head', 'body'].includes(element.tagName),
      );
      expect(elements[0]?.tagName, source).toBe('meta');
      expect(attribute(elements[0]!, 'content'), source).toBe(CHAT_HTML_CSP);
      // The source itself lies after the document's own head.
      const written = source.replace(String.fromCharCode(0xfeff), '');
      expect(html.indexOf(written)).toBeGreaterThan(html.indexOf('<body>'));
    }
  });

  it('denies connections, frames, forms and external resources', () => {
    const directives = new Map(
      CHAT_HTML_CSP.split(';').map((part) => {
        const [name, ...values] = part.trim().split(/\s+/);
        return [name, values.join(' ')] as const;
      }),
    );
    expect(directives.get('default-src')).toBe("'none'");
    expect(directives.get('connect-src')).toBe("'none'");
    expect(directives.get('frame-src')).toBe("'none'");
    expect(directives.get('child-src')).toBe("'none'");
    expect(directives.get('worker-src')).toBe("'none'");
    expect(directives.get('form-action')).toBe("'none'");
    expect(directives.get('base-uri')).toBe("'none'");
    expect(directives.get('object-src')).toBe("'none'");
    expect(directives.get('script-src')).toBe("'unsafe-inline'");
    for (const name of ['img-src', 'font-src', 'media-src', 'style-src']) {
      expect(directives.get(name)).not.toMatch(/https?:|\*|'self'/);
    }
  });

  it('carries the height script and none of the editor bridges', () => {
    const html = chatHtmlDocument('<p data-puddle-source-line="3">x</p>', 'chan_1');
    expect(html).toContain(CHAT_HTML_HEIGHT);
    expect(html).toContain('"chan_1"');
    // It reports the frame it measured in, again whenever the frame itself is resized.
    expect(html).toContain('viewport:innerHeight');
    expect(html).toContain("addEventListener('resize',p)");
    expect(html).not.toContain('puddle-preview-scroll');
    expect(html).not.toContain('puddle-preview-source-reveal');
    expect(html).not.toContain('puddle-preview-find');
    expect(html).not.toContain('data-puddle-source-line-count');
    // The source's own attributes are left as written, never derived.
    expect(html).toContain('<p data-puddle-source-line="3">x</p>');
  });

  it('refuses a channel that could break out of the script', () => {
    expect(() => chatHtmlDocument('', '"</script>')).toThrow();
  });
});
