import { describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS } from '@puddle/shared';
import {
  ATTACHMENT_TEXT,
  attachmentBodyBytes,
  attachmentFailure,
  attachmentText,
  chatAttachments,
  insertableAttachment,
  interruptionText,
  planAttachments,
  refusalText,
} from '../../../src/features/chat/attachments/attachments';

import { forkPeer } from '../../../../shared/test/helpers/version';
const MiB = 1024 * 1024;

/**
 * Attachments in the chat's composer (chat-mode C27). Files land in the
 * worktree's `uploads/` through the upload route (fork 62, C26) and their
 * paths go into the draft, never submitted.
 */
describe('chat attachments', () => {
  it('are offered only on a host that writes into uploads/ and only without a remote transport', () => {
    expect(chatAttachments(forkPeer(62), false)).toBe(true);
    expect(chatAttachments(forkPeer(70), false)).toBe(true);
    // An older daemon ignores `destination` and would write into the worktree root.
    expect(chatAttachments(forkPeer(61), false)).toBe(false);
    expect(chatAttachments(undefined, false)).toBe(false);
    // Remote leases may not name a destination until C33.
    expect(chatAttachments(forkPeer(62), true)).toBe(false);
  });

  it('sends the files that pass and names the ones that do not', () => {
    const plan = planAttachments([
      { name: 'report.pdf', size: 2 * MiB },
      { name: 'photos', size: 0, directory: true },
      { name: 'video.mov', size: ATTACHMENT_LIMITS.fileBytes + 1 },
      { name: 'image.png', size: 10 },
    ]);
    expect(plan.batch).toBeNull();
    expect(plan.send).toEqual([0, 3]);
    expect(plan.refused).toEqual([
      { index: 1, reason: 'folder' },
      { index: 2, reason: 'too-large' },
    ]);
  });

  it('sends a file of exactly the per-file limit', () => {
    expect(planAttachments([{ name: 'a', size: ATTACHMENT_LIMITS.fileBytes }]).send).toEqual([0]);
  });

  it('refuses a whole batch over the file count or the request size before sending anything', () => {
    const many = Array.from({ length: ATTACHMENT_LIMITS.files + 1 }, (_, i) => ({
      name: `f${i}.txt`,
      size: 1,
    }));
    expect(planAttachments(many)).toMatchObject({ batch: 'too-many', send: [] });
    // Twenty passes.
    expect(planAttachments(many.slice(1)).send).toHaveLength(ATTACHMENT_LIMITS.files);
    const big = [
      { name: 'a.bin', size: ATTACHMENT_LIMITS.fileBytes },
      { name: 'b.bin', size: ATTACHMENT_LIMITS.fileBytes },
      { name: 'c.bin', size: 1 },
    ];
    expect(planAttachments(big)).toMatchObject({ batch: 'too-large', send: [] });
    // Refused files do not count toward the batch.
    expect(
      planAttachments([...many.slice(1), { name: 'x', size: 0, directory: true }]).batch,
    ).toBeNull();
  });

  it('counts the form framing toward the request limit, as the daemon reads Content-Length', () => {
    // Two files of exactly the per-file limit fill the request with content alone, so
    // the boundaries and part headers would take it over and the daemon would answer 413.
    const two = [
      { name: 'a.bin', size: ATTACHMENT_LIMITS.fileBytes },
      { name: 'b.bin', size: ATTACHMENT_LIMITS.fileBytes },
    ];
    expect(attachmentBodyBytes(two)).toBeGreaterThan(ATTACHMENT_LIMITS.requestBytes);
    expect(planAttachments(two)).toMatchObject({ batch: 'too-large', send: [] });
    // Leaving room for the framing passes.
    const fits = [
      { name: 'a.bin', size: ATTACHMENT_LIMITS.fileBytes },
      { name: 'b.bin', size: ATTACHMENT_LIMITS.fileBytes - 64 * 1024 },
    ];
    expect(attachmentBodyBytes(fits)).toBeLessThanOrEqual(ATTACHMENT_LIMITS.requestBytes);
    expect(planAttachments(fits).send).toEqual([0, 1]);
  });

  it('reserves at least what a browser writes around each part', () => {
    // A browser boundary is at most 70 characters, a name may grow three times when its
    // quotes and line breaks are escaped, and the type is written as given.
    const name = '"'.repeat(40) + 'é';
    const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const part = 2 + 70 + 2 + 'Content-Disposition: form-data; name="files"; filename=""'.length;
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    const framing = part + 3 * bytes(name) + 2 + 'Content-Type: '.length + bytes(type) + 4 + 2;
    const closing = 2 + 70 + 2 + 2;
    expect(attachmentBodyBytes([{ name, size: 5, type }])).toBeGreaterThanOrEqual(
      5 + framing + closing,
    );
  });

  it('does nothing for an empty drop', () => {
    expect(planAttachments([])).toEqual({ send: [], refused: [], batch: null });
  });

  it('inserts relative uploads/ paths, quoted when they hold a space', () => {
    expect(insertableAttachment('uploads/report.pdf')).toBe('uploads/report.pdf');
    expect(insertableAttachment('uploads/my report-2.pdf')).toBe('"uploads/my report-2.pdf"');
    expect(insertableAttachment('uploads/résumé.pdf')).toBe('uploads/résumé.pdf');
  });

  it('refuses a reply path it cannot insert safely', () => {
    for (const path of [
      'report.pdf',
      '/abs/uploads/report.pdf',
      'uploads/',
      'uploads/../secret',
      'uploads/..',
      'uploads/a/b.pdf',
      'uploads\\a.pdf',
      'uploads/a"b.pdf',
      'uploads/a`b.pdf',
      'uploads/a$b.pdf',
      'uploads/a\nb.pdf',
      'uploads/a\tb.pdf',
      'uploads/a b.pdf',
      'uploads/a‮b.pdf',
      ' uploads/a.pdf',
      'uploads/a.pdf ',
      `uploads/${'a'.repeat(ATTACHMENT_LIMITS.nameBytes + 1)}`,
    ])
      expect(insertableAttachment(path), JSON.stringify(path)).toBeNull();
  });

  it('joins the paths with spaces and ends with one, so typing goes on after them', () => {
    expect(attachmentText(['uploads/a.pdf', '"uploads/b c.png"'])).toBe(
      'uploads/a.pdf "uploads/b c.png" ',
    );
    expect(attachmentText([])).toBe('');
  });

  it('words refusals with bounded names', () => {
    const long = 'n'.repeat(500);
    const text = refusalText(
      [
        { name: long, reason: 'too-large' },
        { name: 'b', reason: 'too-large' },
        { name: 'c', reason: 'too-large' },
        { name: 'd', reason: 'too-large' },
        { name: 'photos', reason: 'folder' },
      ],
      null,
    );
    expect(text).toContain('over 64 MiB');
    expect(text).toContain('and 1 more');
    expect(text).toContain('Folders cannot be attached: photos.');
    expect(text).not.toContain(long);
    expect(text!.length).toBeLessThan(300);
    expect(refusalText([], 'too-many')).toBe(ATTACHMENT_TEXT.tooMany);
    expect(refusalText([], 'too-large')).toBe(ATTACHMENT_TEXT.tooLarge);
    expect(refusalText([], null)).toBeNull();
  });

  it('says nothing was attached only for a refusal, and never shows the error text', () => {
    const refused = (status: number, code: string) =>
      Object.assign(new Error('secret detail'), { status, code });
    expect(attachmentFailure(refused(413, 'upload_too_large'))).toBe(ATTACHMENT_TEXT.refusedSize);
    expect(attachmentFailure(refused(409, 'uploads_not_a_directory'))).toBe(
      ATTACHMENT_TEXT.notAFolder,
    );
    expect(attachmentFailure(refused(400, 'invalid_destination'))).toBe(ATTACHMENT_TEXT.refused);
    for (const error of [refused(502, 'x'), refused(500, 'y'), new TypeError('fetch'), 'odd'])
      expect(attachmentFailure(error)).toBe(ATTACHMENT_TEXT.uncertain);
    expect(Object.values(ATTACHMENT_TEXT).join(' ')).not.toContain('secret detail');
  });

  it('says files may already be in uploads/ after a connection change or Cancel', () => {
    // The daemon may have written them before the abort, or it answered and the
    // reply was set aside, so the note points at uploads/ either way.
    for (const reason of ['connection', 'cancelled'] as const) {
      expect(interruptionText(reason, false)).toContain('No paths were inserted.');
      expect(interruptionText(reason, false)).toContain('Check uploads/ before attaching again.');
      expect(interruptionText(reason, true)).toContain('saved in uploads/');
      expect(interruptionText(reason, true)).toContain('No paths were inserted.');
    }
    // Nothing was sent while the connection was already down.
    expect(ATTACHMENT_TEXT.offline).toContain('Nothing was attached.');
    expect(ATTACHMENT_TEXT.offline).not.toContain('uploads/');
  });

  it('says that files added while a batch runs were not attached', () => {
    expect(ATTACHMENT_TEXT.busy).toBe('Files added while attaching were not attached.');
  });
});
