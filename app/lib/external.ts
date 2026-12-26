/**
 * Links that leave the app. The desktop webview ignores `target="_blank"` and `window.open`,
 * so there they are handed to the system browser.
 */
const isDesktop = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (isDesktop()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('plugin:opener|open_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Routes every `target="_blank"` link to the system browser in the desktop app. */
export function installExternalLinkHandler(): () => void {
  if (!isDesktop()) return () => {};
  const onClick = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.('a[target="_blank"]');
    const href = anchor?.getAttribute('href');
    if (!href || !/^https?:\/\//i.test(href)) return;
    event.preventDefault();
    void openExternal(href);
  };
  document.addEventListener('click', onClick);
  return () => document.removeEventListener('click', onClick);
}
