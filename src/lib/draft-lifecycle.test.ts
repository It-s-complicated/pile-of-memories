import { expect, it, vi } from "vite-plus/test";
import { createDraftLifecycle } from "./draft-lifecycle";

it("reports dismissal once across Cancel and component cleanup", () => {
  const cancelled = vi.fn();
  const draft = createDraftLifecycle(cancelled);
  draft.dismiss();
  draft.dismiss();
  expect(cancelled).toHaveBeenCalledOnce();
});

it("does not report a saved draft when the dialog unmounts", async () => {
  const cancelled = vi.fn();
  const draft = createDraftLifecycle(cancelled);
  await draft.save(async () => {});
  draft.dismiss();
  expect(cancelled).not.toHaveBeenCalled();
});

it("waits for a pending save after Back and excludes a successful save", async () => {
  const cancelled = vi.fn();
  const draft = createDraftLifecycle(cancelled);
  const result = Promise.withResolvers<void>();
  const saving = draft.save(() => result.promise);
  draft.dismiss();
  expect(draft.dismissed).toBe(true);
  expect(cancelled).not.toHaveBeenCalled();
  result.resolve();
  await saving;
  expect(cancelled).not.toHaveBeenCalled();
});

it("reports abandonment after Back if the pending save fails", async () => {
  const cancelled = vi.fn();
  const draft = createDraftLifecycle(cancelled);
  const result = Promise.withResolvers<void>();
  const saving = draft.save(() => result.promise);
  draft.dismiss();
  expect(cancelled).not.toHaveBeenCalled();
  result.reject(new Error("Database unavailable"));
  await expect(saving).rejects.toThrow("Database unavailable");
  draft.dismiss();
  expect(cancelled).toHaveBeenCalledOnce();
});

it("issues a fresh ID only for explicit save-as-new after an earlier version was saved", async () => {
  const draft = createDraftLifecycle(vi.fn());
  const ids: string[] = [];
  const save = async (id: string) => {
    ids.push(id);
  };
  await draft.save(save);
  draft.renewId();
  await draft.save(save);
  expect(ids[0]).not.toBe(ids[1]);
});

it("retries with the same UUID without dismissing or abandoning the draft", async () => {
  const cancelled = vi.fn();
  const draft = createDraftLifecycle(cancelled);
  const save = vi
    .fn<(id: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("Lost response"))
    .mockResolvedValueOnce(undefined);
  await expect(draft.save(save)).rejects.toThrow("Lost response");
  expect(draft.dismissed).toBe(false);
  await draft.save(save);
  const id = save.mock.calls[0][0];
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  expect(save).toHaveBeenNthCalledWith(2, id);
  draft.dismiss();
  expect(cancelled).not.toHaveBeenCalled();
});
