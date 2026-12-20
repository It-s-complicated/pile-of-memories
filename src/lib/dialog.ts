export function showModal(dialog: HTMLDialogElement): () => void {
  const opener = dialog.ownerDocument?.activeElement;
  dialog.showModal();
  return () => {
    dialog.close();
    // Svelte can remove the dialog before close() can restore focus natively.
    if (
      opener?.isConnected &&
      opener instanceof HTMLElement &&
      document.activeElement === document.body
    ) {
      opener.focus({ preventScroll: true });
    }
  };
}
