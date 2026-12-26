/** Alt+Left and a mouse's back button return to the previous page, wherever you are. */
export function installBackShortcuts(goBack: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    const alt = event.altKey && event.key === 'ArrowLeft';
    const mac = event.metaKey && event.key === '[';
    if (!alt && !mac) return;
    event.preventDefault();
    goBack();
  };
  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 3) return;
    event.preventDefault();
    goBack();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('mouseup', onMouseUp);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('mouseup', onMouseUp);
  };
}
