import { describe, expect, it } from 'vitest';
import { peerChildHeader, peerFirstMessage } from '../../src/peers/first-message.js';

/**
 * The child header of roadmap 3.13.2 (peer agents X12). A pure function: X13
 * sends it with the task as a child's first exact ask. The header is plain
 * ASCII with no control byte, and every spliced title and label is cleaned.
 */
const base = {
  caller: {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Main chat',
    provider: 'claude-code',
    label: 'work',
  },
  access: 'read' as const,
  folder: '/srv/repo',
  others: 0,
  mayStart: true,
};

describe('the child header', () => {
  it('tells a read child its access is a request', () => {
    const header = peerChildHeader(base);
    expect(header).toContain('Access requested: Please do not create, change or delete files.');
    expect(header.split('\n')[0]).toBe('[Puddle peer chat]');
    expect(header).toContain(
      'Caller: "Main chat" (claude-code, account work), chat 00000000-0000-4000-8000-000000000001.',
    );
    expect(header).toContain('Folder: /srv/repo. You share it with the caller.');
    expect(header).toContain(
      'You may start peers of your own with puddle-peer. Run its guide first.',
    );
  });

  it('tells a write child it may change files in the folder', () => {
    const header = peerChildHeader({ ...base, access: 'write', others: 2, mayStart: false });
    expect(header).toContain(
      'Access requested: You may change files in this folder. Keep to the files the task names.',
    );
    expect(header).toContain('You share it with the caller, and with 2 other chats.');
    expect(header).toContain('You may not start peers.');
    expect(header).not.toContain('puddle-peer. Run its guide first.');
    expect(peerChildHeader({ ...base, others: 1 })).toContain('and with 1 other chat.');
  });

  it('splices cleaned titles and labels', () => {
    const header = peerChildHeader({
      ...base,
      caller: {
        ...base.caller,
        title: 'Say "hi"\nthen `rm`\u0007 caf\u00e9 \u{1F600}' + 'x'.repeat(200),
        label: "o'neil\tteam",
        provider: 'codex',
      },
    });
    const line = header.split('\n').find((text) => text.startsWith('Caller: '))!;
    const title = /^Caller: "([^"]*)"/.exec(line)![1]!;
    expect(title.startsWith('Say hi then rm cafe ?')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(line).toContain('(codex, account oneil team)');
    for (const ch of header) {
      const code = ch.codePointAt(0)!;
      expect(code === 0x0a || (code >= 0x20 && code <= 0x7e), `byte ${code}`).toBe(true);
    }
  });

  it('names a caller with no title or label plainly', () => {
    const header = peerChildHeader({
      ...base,
      caller: { ...base.caller, title: null, label: null },
    });
    expect(header).toContain('Caller: "Untitled chat" (claude-code, account unknown)');
  });

  it('puts the task after the header', () => {
    const message = peerFirstMessage({ ...base, task: 'Read parser.ts and list its bugs.' });
    expect(message.startsWith(`${peerChildHeader(base)}\n\nTask:\n`)).toBe(true);
    expect(message.endsWith('Task:\nRead parser.ts and list its bugs.')).toBe(true);
  });
});
