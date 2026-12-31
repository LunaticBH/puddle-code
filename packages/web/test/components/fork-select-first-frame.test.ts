import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SelectRoot, useFirstFrameOptions } from '../../src/components/ui/fork-select-first-frame';

const option = (value: string) => createElement('i', { key: value, value });

/** Renders the values of the options the hook keeps, before any effect has run. */
function Probe({ options }: { options: ReactNode }) {
  const kept = useFirstFrameOptions(options);
  const values = (Array.isArray(kept) ? kept : [kept]).map((child) =>
    isValidElement<{ value?: unknown }>(child) ? String(child.props.value ?? '?') : '?',
  );
  return createElement('output', null, values.join(','));
}

const render = (root: Record<string, unknown> | null, options: ReactNode) => {
  const probe = createElement(Probe, { options });
  return renderToStaticMarkup(root === null ? probe : createElement(SelectRoot, root, probe));
};

describe('a closed select on its first frame', () => {
  const list = ['a', 'b', 'c'].map(option);

  it('renders only the chosen option of a controlled select', () => {
    expect(render({ value: 'b' }, list)).toContain('<output>b</output>');
  });

  it('renders only the default option of an uncontrolled select', () => {
    expect(render({ defaultValue: 'c' }, list)).toContain('<output>c</output>');
  });

  it('renders the whole list while open', () => {
    expect(render({ value: 'b', open: true }, list)).toContain('<output>a,b,c</output>');
  });

  it('renders the whole list when no option is chosen', () => {
    expect(render({}, list)).toContain('<output>a,b,c</output>');
  });

  it('renders the whole list when a child is not an option it can read', () => {
    const mixed = [option('a'), createElement('hr', { key: 'line' }), option('b')];
    expect(render({ value: 'a' }, mixed)).toContain('<output>a,?,b</output>');
  });

  it('leaves a list outside its root unchanged', () => {
    expect(render(null, list)).toContain('<output>a,b,c</output>');
  });
});
