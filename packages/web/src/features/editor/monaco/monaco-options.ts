import { useCallback, useLayoutEffect, useState } from 'react';
import type { editor } from 'monaco-editor';

interface IndentationSettings {
  editorTabSize: number;
  editorTabSizeOverride?: number;
}

export function applyEditorIndentation(
  model: Pick<editor.ITextModel, 'detectIndentation' | 'updateOptions'>,
  fallback: number,
  override?: number,
) {
  if (override === undefined) model.detectIndentation(true, fallback);
  else model.updateOptions({ tabSize: override, indentSize: override, insertSpaces: true });
}

const modelIndentation = new WeakMap<
  editor.ITextModel,
  Pick<editor.ITextModelUpdateOptions, 'tabSize' | 'indentSize' | 'insertSpaces'> | undefined
>();

function configureModel(model: editor.ITextModel, fallback: number, override?: number) {
  if (!modelIndentation.has(model)) {
    // Monaco can reapply its global model options when another editor mounts.
    // Retain the per-model result without rescanning or retaining disposed models.
    model.onDidChangeOptions((event) => {
      const indentation = modelIndentation.get(model);
      if (indentation && (event.tabSize || event.indentSize || event.insertSpaces))
        model.updateOptions(indentation);
    });
  }
  modelIndentation.set(model, undefined);
  applyEditorIndentation(model, fallback, override);
  const { tabSize, indentSize, insertSpaces } = model.getOptions();
  modelIndentation.set(model, { tabSize, indentSize, insertSpaces });
}

/** Standalone editor options write global Monaco configuration. Keep indentation
 * local to each model so opening or changing one file cannot reset another. */
export function useEditorIndentation({
  editorTabSize,
  editorTabSizeOverride,
}: IndentationSettings) {
  const [instance, setInstance] = useState<
    editor.IStandaloneCodeEditor | editor.IStandaloneDiffEditor | null
  >(null);

  useLayoutEffect(() => {
    if (!instance) return;
    const editors =
      'getModifiedEditor' in instance
        ? [instance.getOriginalEditor(), instance.getModifiedEditor()]
        : [instance];
    const subscriptions = editors.map((side) => {
      const apply = () => {
        const model = side.getModel();
        if (model) configureModel(model, editorTabSize, editorTabSizeOverride);
      };
      apply();
      return side.onDidChangeModel(apply);
    });
    return () => subscriptions.forEach((subscription) => subscription.dispose());
  }, [instance, editorTabSize, editorTabSizeOverride]);

  return useCallback((editor: editor.IStandaloneCodeEditor | editor.IStandaloneDiffEditor) => {
    setInstance(editor);
    editor.onDidDispose(() => setInstance((current) => (current === editor ? null : current)));
  }, []);
}
