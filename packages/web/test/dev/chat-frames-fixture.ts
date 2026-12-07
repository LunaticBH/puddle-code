import { transcriptPageSchema, type TranscriptEntry } from '@puddle/shared';
import type { ChatPageQuery } from '../../src/features/chat/state/chat-store';
import { chatSession } from '../../src/dev/preview/data';
import { chatEntry, previewTranscriptReply } from '../../src/dev/preview/chat';
import { acquireChatStore } from '../../src/features/chat/queries';
import {
  CHAT_HTML_HEIGHT,
  inlineWorktreeAssets,
} from '../../src/features/editor/previews/html/html-preview-document';

/**
 * The `?frames` conversation of the chat fixture (chat-mode C19): fenced HTML
 * and SVG that try to reach the preview's own server, a tall document, more
 * HTML blocks than may be live at once, documents sized by their own viewport,
 * and links to artifacts. Synthetic
 * only. Every address the blocks try carries `probe=`, so a script can watch
 * the server's requests for any that got through.
 */
export interface FramesFixture {
  sources: { probe: string; tall: string; svg: string; small: string[]; viewport: string[] };
  /** Reports the probe document posted to the page, oldest first. */
  probes(): Array<{ name: string; value: string }>;
  /** The last 200 height reports any chat frame posted, oldest first, to explain a failure. */
  heightReports(): Array<{ channel: string; height: number; viewport: number }>;
  /** The editor mode's document for a small file, to compare with the chat mode. */
  editorDocument(): Promise<string>;
}

export const ARTIFACT_ID = 'demo-artifact_01';
export const CODE_ARTIFACT_ID = '0f8e2c3a-5b1d-4e7f-9a6b-2c4d8e0f1a3b';

export function holdFramesConversation(): {
  requests: ChatPageQuery[];
  fixture: FramesFixture;
} {
  const origin = window.location.origin;
  const probe = [
    '<div id="box" style="height:60px;background:#cde">Probe</div>',
    '<script>',
    `var origin = ${JSON.stringify(origin)};`,
    'function report(name, value) {',
    "  parent.postMessage({ kind: 'chat-frame-probe', name: name, value: value }, '*');",
    '}',
    "document.addEventListener('securitypolicyviolation', function (event) {",
    "  report('violation', event.effectiveDirective);",
    '});',
    "fetch(origin + '/?probe=fetch').then(",
    "  function () { report('fetch', 'loaded'); },",
    "  function () { report('fetch', 'blocked'); }",
    ');',
    'var image = new Image();',
    "image.onload = function () { report('image', 'loaded'); };",
    "image.onerror = function () { report('image', 'blocked'); };",
    "image.src = origin + '/puddle-app.png?probe=image';",
    "var form = document.createElement('form');",
    "form.method = 'post';",
    "form.action = origin + '/?probe=form';",
    'document.body.appendChild(form);',
    'try { form.submit(); } catch (error) {}',
    'setTimeout(function () {',
    "  document.getElementById('box').style.height = '150px';",
    "  report('alive', 'grown');",
    '}, 400);',
    '</script>',
  ].join('\n');
  const tall = '<div style="height:3000px">A tall document</div>';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">',
    "<script>parent.postMessage({ kind: 'chat-frame-probe', name: 'svg', value: 'ran' }, '*');</script>",
    `<image href="${origin}/puddle-app.png?probe=svg" width="10" height="10"/>`,
    '<rect width="120" height="60" fill="#4a8"/>',
    '</svg>',
  ].join('\n');
  const small = Array.from({ length: 5 }, (_, index) => `<p>Small frame ${index + 1}</p>`);
  // Documents sized by their own viewport: exactly the frame, half of it, and the frame plus the
  // body's default margins (chat-mode C19 review).
  const viewport = [
    '<style>html,body{margin:0;height:100%}</style><div style="height:100%;background:#cde">Fills</div>',
    '<style>body{margin:0}</style><div style="height:50vh;background:#dec">Half</div>',
    '<style>body{height:100vh}</style><div>Viewport and margins</div>',
  ];
  const fence = (language: string, code: string) => ['```' + language, code, '```'].join('\n');
  const entries: TranscriptEntry[] = [
    chatEntry.user('fq0', 0, 'Draw me something.'),
    chatEntry.assistant(
      'fx1',
      1,
      [
        `The artifact is at https://claude.ai/artifact/${ARTIFACT_ID} and the code one is`,
        `[here](https://claude.ai/code/artifact/${CODE_ARTIFACT_ID}). This is not one:`,
        'https://claude.ai.example.com/artifact/fake.',
        '',
        fence('svg', svg),
        '',
        'A page that tries to reach out:',
        '',
        fence('html', probe),
        '',
        'A tall page:',
        '',
        fence('html', tall),
        '',
        ...small.flatMap((source) => [fence('html', source), '']),
        ...viewport.flatMap((source) => [fence('html', source), '']),
      ].join('\n'),
      'msg-f1',
    ),
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  const probes: Array<{ name: string; value: string }> = [];
  const heights: Array<{ channel: string; height: number; viewport: number }> = [];
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    const data = event.data as { kind?: unknown; name?: unknown; value?: unknown } | null;
    if (data?.kind === CHAT_HTML_HEIGHT) {
      const report = data as { channel?: unknown; height?: unknown; viewport?: unknown };
      heights.push({
        channel: String(report.channel),
        height: Number(report.height),
        viewport: Number(report.viewport),
      });
      if (heights.length > 200) heights.shift();
    }
    if (data?.kind !== 'chat-frame-probe') return;
    probes.push({ name: String(data.name), value: String(data.value) });
  });
  return {
    requests,
    fixture: {
      sources: { probe, tall, svg, small, viewport },
      probes: () => probes.map((report) => ({ ...report })),
      heightReports: () => heights.map((report) => ({ ...report })),
      editorDocument: () =>
        inlineWorktreeAssets(
          chatSession.id,
          'page.html',
          '<p>Editor</p>',
          new Map(),
          14,
          undefined,
          'scroll-channel',
          'find-channel',
        ),
    },
  };
}
