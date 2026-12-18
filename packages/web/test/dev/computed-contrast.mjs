/* global getComputedStyle, Element */
// Contrast between computed CSS colours, for the browser checks. A computed colour may be
// `rgb()`, `rgba()` or `color(srgb …)` and may carry alpha, so a colour is first laid over
// what is under it. The WCAG maths is the token checker's own (scripts/contrast.mjs).
import { contrastRatio } from '../../scripts/contrast.mjs';

/** A computed CSS colour as `{ r, g, b, a }`, with channels in 0–255 and alpha in 0–1. */
export function parseColour(css) {
  const value = css.trim();
  const numbers = (value.match(/-?[\d.]+(e-?\d+)?/g) ?? []).map(Number);
  if (value.startsWith('color(srgb')) {
    const [r, g, b, a = 1] = numbers;
    return { r: r * 255, g: g * 255, b: b * 255, a };
  }
  if (value.startsWith('rgb')) {
    const [r, g, b, a = 1] = numbers;
    return { r, g, b, a };
  }
  throw new Error(`not a computed colour: ${css}`);
}

/** `top` laid over the opaque `bottom`. */
export function over(top, bottom) {
  const mix = (t, b) => t * top.a + b * (1 - top.a);
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a: 1 };
}

/**
 * The opaque colour of a stack of backgrounds, listed from the element out to the page's
 * root (as `backgrounds()` below reads them). White under the root, as the browser paints.
 */
export function flatten(stack) {
  let colour = { r: 255, g: 255, b: 255, a: 1 };
  for (const css of [...stack].reverse()) colour = over(parseColour(css), colour);
  return colour;
}

const hex = ({ r, g, b }) =>
  `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;

/** The WCAG contrast between a text colour (laid over `ground`) and the opaque `ground`. */
export function contrast(text, ground) {
  const base = typeof ground === 'string' ? flatten([ground]) : ground;
  const ink = over(typeof text === 'string' ? parseColour(text) : text, base);
  return Math.round(contrastRatio(hex(ink), hex(base)) * 100) / 100;
}

/**
 * Runs in the page: the background colour of `element` and of each ancestor, element first.
 * Pass it to `page.evaluate` or `locator.evaluate` and hand the result to `flatten`.
 */
export function backgrounds(element) {
  const stack = [];
  for (let node = element; node instanceof Element; node = node.parentElement)
    stack.push(getComputedStyle(node).backgroundColor);
  return stack;
}
