import { appearanceFont } from '../../../lib/appearance/fonts';
import { languageForPath } from '../monaco/languages';
import { useEffect, useRef } from 'react';
import Editor from '@monaco-editor/react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useFileEditorSettings } from '../settings/file-editor-settings';
import { debounce, type Debounced } from '../../../lib/debounce';
import { useHotkeyLabel } from '../../../lib/navigation/hotkeys';
import {
  putUntitled,
  updateCachedUntitled,
  useUntitledFile,
} from '../../../lib/queries/untitled-queries';
import { useCurrentProfileId } from '../../profile/profile-store';
import { registerEditorKeybindings } from '../monaco/editor-keybindings';
import { THEME_NAME, monaco } from '../monaco/monaco-setup';
import { useEditorIndentation } from '../monaco/monaco-options';
import { publishUntitledContent, requestUntitledSave } from '../buffers/untitled-save-store';
import { useCodeViewState } from '../monaco/monaco-view-state';
import { UNTITLED_SESSION } from '@puddle/shared';
import { desktopWindowContext } from '../../windows/window-context';
import { desktopContentState } from '../../windows/state/content-state';
import { registerUntitledWriter } from '../buffers/untitled-writers';

/** How long after the last keystroke the draft persists to the profile store. */
const PERSIST_DEBOUNCE_MS = 800;

/**
 * The body of an `untitled` tab (SPEC §8): a worktree-agnostic draft living in
 * the profile's untitled store. Edits persist continuously (debounced) to the
 * daemon, so the draft survives reloads and other machines see it; ⌘S opens
 * the Workspace's save-as dialogue, which places the draft into the bound
 * worktree and swaps this tab for an ordinary file tab. Deliberately outside
 * the shared buffer store — that machinery (drafts, peer sync, 409 flows) is
 * keyed to worktree files, which a draft only becomes on save.
 */
export function UntitledTabBody({ name }: { name: string }) {
  const settings = useFileEditorSettings();
  const bindIndentation = useEditorIndentation(settings);
  const profileId = useCurrentProfileId();
  const restoreView = useCodeViewState([profileId, name]);
  const file = useUntitledFile(profileId, name);
  const queryClient = useQueryClient();
  const saveKey = useHotkeyLabel('editor.save');
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const writerRef = useRef<Debounced<[content: string]> | null>(null);

  useEffect(() => {
    if (profileId === null) return;
    const pending = new Set<Promise<unknown>>();
    const writer = debounce((content: string) => {
      const write = putUntitled(profileId, name, content);
      pending.add(write);
      void write
        .catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Draft not saved'))
        .finally(() => pending.delete(write));
    }, PERSIST_DEBOUNCE_MS);
    const unregister = registerUntitledWriter(profileId, name, async () => {
      writer.cancel();
      await Promise.all([...pending]);
    });
    writerRef.current = writer;
    return () => {
      writer.flush();
      // Inactive tabs still own outstanding writes; keep them visible to discard.
      void Promise.allSettled([...pending]).then(unregister);
      writerRef.current = null;
    };
  }, [profileId, name]);

  if (profileId === null) return null;
  const identity = { session: UNTITLED_SESSION, path: name };
  const windowContent = desktopWindowContext() ? desktopContentState(profileId) : null;
  if (file.error) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-fg-muted">
        {file.error instanceof Error ? file.error.message : 'Failed to load the draft'}
      </div>
    );
  }
  if (file.data === undefined) {
    return <div className="p-3 text-xs text-fg-muted">…</div>;
  }

  const saveAs = () => {
    const editor = editorRef.current;
    if (!editor) return;
    writerRef.current?.flush();
    requestUntitledSave({ name, content: editor.getValue() });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="bg-surface px-3 py-1 text-xs text-fg-muted">
        Draft — not in any worktree; {saveKey} saves it into one
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          path={`puddle-untitled://${profileId}/${name}`}
          language={settings.editorLanguage ?? languageForPath(name)}
          defaultValue={windowContent?.buffer(identity)?.content ?? file.data.content}
          theme={THEME_NAME}
          keepCurrentModel={false}
          saveViewState={false}
          loading={<div className="p-3 text-xs text-fg-muted">…</div>}
          onMount={(editor) => {
            bindIndentation(editor);
            restoreView(editor);
            editorRef.current = editor;
            const unregister = windowContent?.registerBuffer(identity, () => {
              const model = editor.getModel();
              if (!model || model.isDisposed()) return windowContent.buffer(identity) ?? null;
              return { ...identity, content: model.getValue(), baseMtimeMs: 0 };
            });
            editor.onDidDispose(() => unregister?.());
            windowContent?.bufferChanged(identity);
            publishUntitledContent(name, editor.getValue());
            registerEditorKeybindings(editor, {
              onSave: saveAs,
              fileSettingsKey: settings.fileSettingsKey,
            });
          }}
          onChange={(value) => {
            const content = value ?? '';
            publishUntitledContent(name, content);
            windowContent?.bufferChanged(identity);
            updateCachedUntitled(queryClient, profileId, name, content);
            writerRef.current?.(content);
          }}
          options={{
            cursorBlinking: 'solid',
            automaticLayout: true,
            fontFamily: appearanceFont(settings.editorFont, true),
            fontSize: settings.editorFontSize,
            minimap: { enabled: false },
            fixedOverflowWidgets: true,
            scrollBeyondLastLine: false,
            wordWrap: settings.editorWordWrap ? 'on' : 'off',
          }}
        />
      </div>
    </div>
  );
}
