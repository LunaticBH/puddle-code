import DOMPurify from 'dompurify';

/**
 * The shared link rule, installed when this module loads (as it was when it
 * lived in `MarkdownPreview.tsx`): external http(s) links open a new tab and
 * carry no opener or referrer. The Markdown preview and the chat both import
 * this module, so they treat links alike.
 */
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && /^https?:/i.test(node.getAttribute('href') ?? '')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/** DOMPurify's default profile with the link rule above. */
export function sanitizeMarkdownHtml(html: string): string {
  return DOMPurify.sanitize(html);
}
