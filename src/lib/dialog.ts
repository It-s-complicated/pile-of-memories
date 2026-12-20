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

// Some phone keyboards resize only the visual viewport, leaving a fixed
// panel's footer beneath the keyboard even with dynamic viewport units.
export function fitKeyboard(panel: HTMLElement) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const resize = () => {
    panel.style.setProperty("--visible-height", viewport.height + "px");
    panel.style.setProperty("--visible-top", viewport.offsetTop + "px");
  };
  resize();
  viewport.addEventListener("resize", resize);
  viewport.addEventListener("scroll", resize);
  return () => {
    viewport.removeEventListener("resize", resize);
    viewport.removeEventListener("scroll", resize);
    panel.style.removeProperty("--visible-height");
    panel.style.removeProperty("--visible-top");
  };
}
