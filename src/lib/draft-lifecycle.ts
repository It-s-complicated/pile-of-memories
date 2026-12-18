/** Reports abandonment only once the outcome of any in-flight save is known. */
export function createDraftLifecycle(onCancel: () => void) {
  // A retry after a lost response must refer to the same capture.
  let id = crypto.randomUUID();
  let dismissed = false;
  let saved = false;
  let cancelled = false;
  let pendingSaves = 0;

  function reportCancellation(): void {
    if (!dismissed || saved || cancelled || pendingSaves > 0) return;
    cancelled = true;
    onCancel();
  }

  return {
    get dismissed() {
      return dismissed;
    },
    dismiss(): void {
      dismissed = true;
      reportCancellation();
    },
    // Only after an explicit conflict, never for a network failure.
    renewId(): void {
      id = crypto.randomUUID();
    },
    async save(create: (id: string) => Promise<void>): Promise<void> {
      pendingSaves += 1;
      try {
        await create(id);
        saved = true;
      } finally {
        pendingSaves -= 1;
        reportCancellation();
      }
    },
  };
}
