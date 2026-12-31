import { describe, expect, it, vi } from 'vitest';
import { applyEditorIndentation } from '../../../src/features/editor/monaco/monaco-options';

describe('applyEditorIndentation', () => {
  it('detects indentation with the configured fallback width in automatic mode', () => {
    const model = { detectIndentation: vi.fn(), updateOptions: vi.fn() };
    applyEditorIndentation(model, 3);
    expect(model.detectIndentation).toHaveBeenCalledWith(true, 3);
    expect(model.updateOptions).not.toHaveBeenCalled();
  });

  it('applies a numeric override to both display and indentation on the current model', () => {
    const model = { detectIndentation: vi.fn(), updateOptions: vi.fn() };
    applyEditorIndentation(model, 2, 8);
    expect(model.updateOptions).toHaveBeenCalledWith({
      tabSize: 8,
      indentSize: 8,
      insertSpaces: true,
    });
    expect(model.detectIndentation).not.toHaveBeenCalled();
  });
});
