import { useEffect } from 'react';
import { onThemeChange } from '../../../lib/appearance/theme';
import { skipContentMutations } from './fork-ink-mutations';

const selector = '[data-wallpaper-ink]';
const samples = [0.1, 0.3, 0.5, 0.7, 0.9];

/** Resolve a CSS paint to the same sRGB bytes the sampling canvas uses. */
function readColour(context: CanvasRenderingContext2D, value: string) {
  context.fillStyle = value.trim();
  context.fillRect(0, 0, 1, 1);
  return context.getImageData(0, 0, 1, 1).data;
}

function luminance(pixels: Uint8ClampedArray, offset = 0) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, channel) => {
    const value = pixels[offset + channel]! / 255;
    return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

/** Snapshot local SVG paint without UI, fonts or external resources. */
async function renderArtwork(root: HTMLElement, width: number, height: number) {
  const svg = root.querySelector<SVGSVGElement>(':scope > svg.workspace-wallpaper');
  if (!svg) return null;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  const originals = svg.querySelectorAll<SVGElement>('*');
  copy.querySelectorAll<SVGElement>('*').forEach((node, index) => {
    const style = getComputedStyle(originals[index]!);
    for (const attribute of ['fill', 'stroke', 'stop-color', 'opacity', 'stop-opacity']) {
      if (node.hasAttribute(attribute) && !node.getAttribute(attribute)?.startsWith('url(')) {
        node.setAttribute(attribute, style.getPropertyValue(attribute));
      }
    }
  });
  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }),
  );
  try {
    return await loadImage(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function useWallpaperInk(
  rootRef: React.RefObject<HTMLElement | null>,
  pattern: string,
  source?: string | null,
) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    let frame = 0;
    let version = 0;
    let groups: HTMLElement[] = [];
    const resize = new ResizeObserver(() => schedule());
    const scan = () => {
      const next = [...root.querySelectorAll<HTMLElement>(selector)];
      if (next.length === groups.length && next.every((group, i) => group === groups[i])) return;
      for (const group of groups) resize.unobserve(group);
      groups = next;
      for (const group of groups) resize.observe(group);
      schedule();
    };

    const sample = async () => {
      const request = ++version;
      const bounds = root.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !groups.length) return;
      const scale = Math.min(1, 240 / Math.max(bounds.width, bounds.height));
      canvas.width = Math.max(1, Math.round(bounds.width * scale));
      canvas.height = Math.max(1, Math.round(bounds.height * scale));
      const { width, height } = canvas;
      const style = getComputedStyle(root);
      const dark = luminance(readColour(context, style.getPropertyValue('--navy-800')));
      const light = luminance(readColour(context, style.getPropertyValue('--mist-100')));
      const base = style.backgroundColor;
      context.fillStyle = base;
      context.fillRect(0, 0, width, height);
      if (pattern === 'diagonal') {
        // Match the six facets in background.css. Each sector starts with the
        // previous colour, then interpolates to the edge of its own palette.
        const gradient = context.createConicGradient(-0.4 * Math.PI, width * 0.68, height * 0.62);
        const stops = [
          [0, '--wall-light'],
          [58, '--wall-mist'],
          [58, '--wall-side'],
          [122, '--wall-main'],
          [122, '--wall-mist'],
          [206, '--bg-workspace'],
          [206, '--wall-main'],
          [274, '--wall-side'],
          [274, '--wall-mist'],
          [360, '--wall-light'],
        ] as const;
        for (const [angle, token] of stops)
          gradient.addColorStop(angle / 360, style.getPropertyValue(token).trim());
        context.fillStyle = gradient;
        context.fillRect(0, 0, width, height);
      }
      try {
        const artwork = source ? await loadImage(source) : await renderArtwork(root, width, height);
        if (request !== version) return;
        if (artwork && source) {
          const cover = Math.max(width / artwork.width, height / artwork.height);
          const w = artwork.width * cover;
          const h = artwork.height * cover;
          context.drawImage(artwork, (width - w) / 2, (height - h) / 2, w, h);
          context.fillStyle = style.getPropertyValue('--workspace-image-overlay').trim();
          context.fillRect(0, 0, width, height);
        } else if (artwork) {
          context.drawImage(artwork, 0, 0, width, height);
        }
        const pixels = context.getImageData(0, 0, width, height).data;
        for (const group of groups) {
          const rect = group.getBoundingClientRect();
          const scores = samples
            .flatMap((x) =>
              samples.map((y) => {
                const px = Math.max(
                  0,
                  Math.min(
                    width - 1,
                    Math.round((rect.left + x * rect.width - bounds.left) * scale),
                  ),
                );
                const py = Math.max(
                  0,
                  Math.min(
                    height - 1,
                    Math.round((rect.top + y * rect.height - bounds.top) * scale),
                  ),
                );
                return luminance(pixels, (py * width + px) * 4);
              }),
            )
            .sort((a, b) => a - b);
          const darkContrast = (scores[2]! + 0.05) / (dark + 0.05);
          const lightContrast = (light + 0.05) / (scores[scores.length - 3]! + 0.05);
          group.dataset.wallpaperInk = darkContrast >= lightContrast ? 'dark' : 'light';
          group.toggleAttribute(
            'data-wallpaper-backing',
            Math.max(darkContrast, lightContrast) < 4.5,
          );
        }
      } catch {
        // Keep the theme's ink if a wallpaper is unavailable to the canvas.
        if (request !== version) return;
        for (const group of groups) {
          group.dataset.wallpaperInk = '';
          group.removeAttribute('data-wallpaper-backing');
        }
      }
    };

    function schedule() {
      ++version;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void sample();
      });
    }
    // Fork: terminal, chat and editor output does not rescan (fork-ink-mutations.ts).
    const changes = new MutationObserver(skipContentMutations(scan));
    changes.observe(root, { childList: true, subtree: true });
    resize.observe(root);
    scan();
    const off = onThemeChange(schedule);
    return () => {
      ++version;
      cancelAnimationFrame(frame);
      off();
      changes.disconnect();
      resize.disconnect();
      for (const group of groups) {
        group.dataset.wallpaperInk = '';
        group.removeAttribute('data-wallpaper-backing');
      }
    };
  }, [rootRef, pattern, source]);
}
