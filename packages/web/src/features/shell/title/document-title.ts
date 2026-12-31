import { useEffect } from 'react';

type TitleScope = 'hostname' | 'page' | 'settings';
const titles = new Map<TitleScope, { name: string }>();

export function editorDocumentTitle(
  page = 'Home',
  hostname = globalThis.location?.hostname || 'localhost',
): string {
  return `${page} — ${hostname}`;
}

/** Settings can cover any page while both the underlying page and host continue to change. */
export function registerDocumentTitle(scope: TitleScope, name: string): () => void {
  const owner = { name };
  const publish = () => {
    document.title = editorDocumentTitle(
      titles.get('settings')?.name ?? titles.get('page')?.name,
      titles.get('hostname')?.name,
    );
  };
  titles.set(scope, owner);
  publish();
  return () => {
    if (titles.get(scope) !== owner) return;
    titles.delete(scope);
    publish();
  };
}

export function useDocumentTitle(scope: TitleScope, name: string | undefined): void {
  useEffect(() => (name ? registerDocumentTitle(scope, name) : undefined), [scope, name]);
}
