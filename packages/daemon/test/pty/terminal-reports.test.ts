import { describe, expect, it } from 'vitest';
import { terminalReportsOnly } from '../../src/pty/terminal-reports.js';
import { ownerTyped } from '../../src/sessions/migration/passive-input.js';
import { ownerKeyed } from '../../src/peers/owner-keys.js';

/**
 * What a viewer's terminal sends on its own never counts as the owner typing
 * in the runtime owner (peer agents X50). Real run 5 saw one message of
 * exactly `ESC [ O`, a focus-out report, after an account switch with the
 * chat's page open.
 */
const REPORTS: Array<[string, string]> = [
  ['focus out, as real run 5 saw it', '\x1b[O'],
  ['focus in', '\x1b[I'],
  ['background colour', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'],
  ['foreground colour with BEL', '\x1b]10;rgb:d4d4/d4d4/d4d4\x07'],
  ['palette colour', '\x1b]4;1;rgb:cd/31/31\x1b\\'],
  ['mode report', '\x1b[?2004;1$y'],
  ['ANSI mode report', '\x1b[4;2$y'],
  ['XTVERSION', '\x1bP>|xterm.js(6.0.0)\x1b\\'],
  ['DA3', '\x1bP!|00000000\x1b\\'],
  ['cursor position', '\x1b[12;40R'],
  ['primary device attributes', '\x1b[?1;2c'],
  ['SGR pointer press', '\x1b[<0;11;6M'],
  ['SGR pointer release', '\x1b[<0;11;6m'],
  ['SGR wheel', '\x1b[<64;11;6M'],
  ['SGR motion', '\x1b[<35;11;6M'],
  ['SGR pixel coordinates', '\x1b[<65;100;96M'],
  ['legacy pointer press', '\x1b[M !!'],
  ['legacy pointer release', '\x1b[M#!!'],
  ['legacy wheel', '\x1b[M`!!'],
  ['legacy motion', '\x1b[MC!!'],
  ['two reports in one message', '\x1b[O\x1b[<0;11;6M'],
];

const OWNER: Array<[string, string]> = [
  ['a key', 'x'],
  ['Enter', '\r'],
  ['Escape', '\x1b'],
  ['a cursor key, which can recall history', '\x1b[A'],
  ['a cursor key in application mode', '\x1bOB'],
  ['a modified cursor key', '\x1b[1;5C'],
  ['modified F3, which shares a cursor report shape', '\x1b[1;2R'],
  ['a paste', '\x1b[200~hello\nworld\x1b[201~'],
  ['a report mixed with a key', '\x1b[Ox'],
  ['a key before a report', 'x\x1b[<0;11;6M'],
  ['a report mixed with a cursor key', '\x1b[I\x1b[A'],
];

describe('terminalReportsOnly (X50)', () => {
  it.each(REPORTS)('%s is only what a terminal sends on its own', (_name, data) => {
    expect(terminalReportsOnly(data)).toBe(true);
  });

  it.each(OWNER)('%s is the owner input', (_name, data) => {
    expect(terminalReportsOnly(data)).toBe(false);
  });

  it('reads an empty message as no report, so nothing about it changes', () => {
    expect(terminalReportsOnly('')).toBe(false);
  });

  it('leaves the other two reads as they were', () => {
    // A pointer press is a click to the unattended mark (ownerTyped) and a
    // cursor key is a watching key to the takeover (ownerKeyed).
    expect(ownerTyped('\x1b[<0;11;6M')).toBe(true);
    expect(ownerKeyed('\x1b[A')).toBe(false);
    expect(ownerTyped('\x1b[O')).toBe(false);
    expect(ownerKeyed('\x1b[O')).toBe(false);
  });
});
