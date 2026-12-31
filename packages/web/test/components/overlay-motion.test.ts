import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OVERLAY_ENTER_MS, OVERLAY_EXIT_MS } from '../../src/components/ui/overlay-timing';
// @ts-expect-error plain-mjs module shared with scripts/check-tokens.mjs
import { contrastRatio } from '../../scripts/contrast.mjs';

/**
 * Overlay paint and motion (roadmap responsiveness L1). A popup must be usable
 * at once: the enter motion stays short and no dialog blurs what lies behind
 * it, since a backdrop filter drops most frames on a slow graphics path. The
 * timing itself is measured by test/dev/perf-popups.mjs.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const motion = read('../../src/components/ui/overlay-motion.css');

/** The animation shorthand of the rule whose selector contains `selector`. */
function animationOf(selector: string): string {
  const start = motion.indexOf(selector);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = motion.slice(motion.indexOf('{', start) + 1, motion.indexOf('}', start));
  const match = /animation:\s*([^;]+);/.exec(body);
  expect(match, selector).not.toBeNull();
  return match![1];
}

describe('overlay motion', () => {
  it('keeps the enter and exit short and ends the motion in its stated time', () => {
    expect(OVERLAY_ENTER_MS).toBe(90);
    expect(OVERLAY_EXIT_MS).toBe(60);
  });

  it('uses the shared durations for every dialog, popover, menu, select and tooltip', () => {
    expect(animationOf('.overlay-content-motion:is(')).toBe(
      `overlay-appear ${OVERLAY_ENTER_MS}ms ease-out`,
    );
    expect(animationOf(".overlay-content-motion[data-state='closed']")).toBe(
      `overlay-disappear ${OVERLAY_EXIT_MS}ms ease-in`,
    );
    expect(animationOf(".overlay-backdrop-motion[data-state='open']")).toBe(
      `overlay-backdrop-appear ${OVERLAY_ENTER_MS}ms ease-out`,
    );
    expect(animationOf(".overlay-backdrop-motion[data-state='closed']")).toBe(
      `overlay-backdrop-appear ${OVERLAY_EXIT_MS}ms ease-in reverse`,
    );
  });

  it('keeps a popup opaque from its first frame and lets it grow in (R3)', () => {
    const start = motion.indexOf('@keyframes overlay-appear');
    expect(start).toBeGreaterThanOrEqual(0);
    // The keyframes block ends at the first closing brace on a line of its own.
    const block = motion.slice(start, motion.indexOf('\n}', start));
    const opacities = [...block.matchAll(/opacity:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    expect(opacities.filter((value) => value !== 1)).toEqual([]);
    expect(block).toMatch(/from\s*\{[^}]*scale:\s*0\.97/);
  });

  it('fades the content in gently inside the opaque surface (HUMANS.md)', () => {
    const start = motion.indexOf('@keyframes overlay-content-appear');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = motion.slice(start, motion.indexOf('\n}', start));
    // Readable on the first frame, and still a visible fade.
    const from = /from\s*\{[^}]*opacity:\s*([\d.]+)/.exec(block);
    expect(from).not.toBeNull();
    expect(Number(from![1])).toBeGreaterThanOrEqual(0.6);
    expect(Number(from![1])).toBeLessThan(1);
    // Only on a surface's own children, at the enter time, in the base layer
    // so a child's own animation still wins.
    const rule = motion.indexOf(`overlay-content-appear ${OVERLAY_ENTER_MS}ms ease-out;`);
    expect(rule).toBeGreaterThan(start);
    const before = motion.slice(motion.lastIndexOf('@layer base', rule), rule);
    expect(before).toMatch(/^@layer base \{\s*:where\(/);
    // Since 0.6 a dialogue's surface is known by its fill (`bg-surface`) as well as an outline.
    expect(before).toMatch(
      /\.overlay-content-motion:is\(\.overlay-surface, \.island-outline, \.bg-surface\)/,
    );
    // Its own children that are not disabled rows (see the case on disabled rows below).
    expect(before).toMatch(/\)\s*>\s*:where\(:not\([^)]*\)\)\s*\{\s*animation:\s*$/);
  });

  it('keeps every text token at its AA floor on the first frame of the content fade', () => {
    const start = motion.indexOf('@keyframes overlay-content-appear');
    const block = motion.slice(start, motion.indexOf('\n}', start));
    const from = Number(/from\s*\{[^}]*opacity:\s*([\d.]+)/.exec(block)![1]);
    const tokens = read('../../src/styles/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const declarations = (selector: string) => {
      const at = tokens.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      const body = tokens.slice(at, tokens.indexOf('}', at));
      return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]));
    };
    const primitives = declarations(':root');
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const hex = (channels: number[]) =>
      `#${channels.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
    // The floors of scripts/check-tokens.mjs, over the popup surface (`bg-elevated`).
    const floors: Array<[string, number]> = [
      ['--text-primary', 4.5],
      ['--text-secondary', 4.5],
      ['--text-muted', 3],
    ];
    for (const theme of ["[data-theme='dark']", "[data-theme='light']"]) {
      const vars = declarations(theme);
      const value = (name: string): string => {
        const raw = (vars.get(name) ?? primitives.get(name))!.trim();
        const ref = /^var\((--[\w-]+)\)$/.exec(raw);
        return ref ? value(ref[1]!) : raw;
      };
      const background = value('--bg-elevated');
      for (const [token, floor] of floors) {
        // The content at `from` opacity over the opaque surface.
        const shown = rgb(value(token)).map(
          (c, i) => rgb(background)[i]! + from * (c - rgb(background)[i]!),
        );
        const ratio = contrastRatio(hex(shown), background) as number;
        expect(ratio, `${theme} ${token} at ${from}`).toBeGreaterThanOrEqual(floor);
      }
    }
  });

  it('fades the content of each island in a dialogue that has no surface of its own', () => {
    const at = motion.indexOf(
      '.overlay-content-motion:not(.overlay-surface, .island-outline, .bg-surface)',
    );
    expect(at).toBeGreaterThan(motion.indexOf('@layer base'));
    const rule = motion.slice(at, motion.indexOf('}', at));
    expect(rule).toMatch(/>\s*:is\(\.island-outline, \.bg-surface\),/);
    expect(rule).toMatch(
      />\s*\*\s*>\s*\.control-tray\s*\)\s*>\s*:where\(:not\([^)]*\)\)\s*\{\s*animation:\s*overlay-content-appear 90ms ease-out;/,
    );
  });

  it('leaves a disabled row out of the content fade, so it never shows brighter than it rests', () => {
    // The fade starts at 0.8 and has no end, so a row dimmed to 0.5 would start brighter than it
    // settles. Every branch of the fade's selector ends in children that are not disabled, kept
    // at no specificity so a child's own animation still wins.
    const rule = motion.indexOf(`overlay-content-appear ${OVERLAY_ENTER_MS}ms ease-out;`);
    const selector = motion.slice(motion.lastIndexOf('@layer base', rule), rule);
    const exclusion =
      /\)\s*>\s*:where\(:not\(\[data-disabled\], \[aria-disabled='true'\], :disabled\)\)\s*(?:,|\{)/g;
    expect([...selector.matchAll(exclusion)]).toHaveLength(2);
    // No branch fades every child.
    expect(selector).not.toMatch(/\)\s*>\s*\*\s*(?:,|\{)/);
  });

  it('never blurs behind a dialog or the chat bands', () => {
    expect(read('../../src/components/ui/dialog.tsx')).not.toMatch(/backdrop-blur|backdrop-filter/);
    const chat = read('../../src/features/chat/ChatPane.tsx');
    for (const band of ['data-chat-header-band', 'data-chat-footer']) {
      const at = chat.indexOf(band);
      expect(at, band).toBeGreaterThanOrEqual(0);
      const className = /className="([^"]*)"/.exec(chat.slice(at))![1];
      expect(className, band).not.toMatch(/backdrop-blur/);
      expect(className, band).toMatch(/chat-ground-band/);
    }
  });

  it('gives the host peek a translucent ground in place of a blur (D2)', () => {
    const peek = read('../../src/features/host/HostPeekOverlay.tsx');
    const at = peek.indexOf('data-host-peek');
    expect(at).toBeGreaterThanOrEqual(0);
    const className = /className="([^"]*)"/.exec(peek.slice(at))![1];
    expect(className).not.toMatch(/backdrop-blur|backdrop-filter/);
    expect(className).toMatch(/\bbg-ground\/\d+\b/);
  });
});
