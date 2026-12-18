import { render } from "svelte/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { IdeaDraft } from "../lib/exploration";

const { page } = vi.hoisted(() => ({
  page: {
    url: new URL("https://memories.test/?action=new-memory"),
    shallow: null as { url: URL } | null,
    state: {},
  },
}));

vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$app/state", () => ({ page }));
vi.mock("../lib/exploration-analytics.remote", () => ({ trackExplorationEvent: vi.fn() }));

import CaptureDialog from "./CaptureDialog.svelte";

async function capture(initialDraft?: IdeaDraft) {
  return (
    await render(CaptureDialog, {
      props: {
        initialDraft,
        oncreate: vi.fn(),
        onclose: vi.fn(),
      },
    })
  ).body;
}

beforeEach(() => {
  page.url = new URL("https://memories.test/?action=new-memory");
  page.shallow = null;
});

it("prefills normal capture directly from the visible share URL", async () => {
  page.shallow = {
    url: new URL(
      "https://memories.test/?action=new-memory&share_title=Read&share_text=Gr%C3%BC%C3%9Fe&share_url=https%3A%2F%2Fexample.com",
    ),
  };
  const html = await capture();
  expect(html).toContain("Read\n\nGrüße\n\nhttps://example.com</textarea>");
  expect(html).toMatch(/type="submit"[^>]*>Save<\/button>/);
  expect(html).not.toContain("Continue");
  expect(html).not.toContain("Review");
  expect(html).not.toContain("Create card");
});

it("starts ordinary capture empty after the share parameters have been consumed", async () => {
  const html = await capture();
  expect(html).toMatch(/<textarea\b[^>]*><\/textarea>/);
  expect(html).toMatch(/type="submit"[^>]*disabled[^>]*>Save<\/button>/);
});

it("keeps oversized shares editable without offering to save truncated text", async () => {
  const text = "a".repeat(8001);
  page.url.searchParams.set("share_text", text);
  const html = await capture();
  expect(html).toContain(text);
  expect(html).toContain("Shorten it to 8,000 characters");
  expect(html).toMatch(/type="submit"[^>]*disabled[^>]*>Save<\/button>/);
});

it("lets an idea be saved with its supplied title, kind and source links immediately", async () => {
  const html = await capture({
    title: "Test a thought",
    kind: "idea",
    body: "A new idea\n\n## Inspired by\n\n- [A card](?memory=source)",
  });
  expect(html).toContain('value="Test a thought"');
  expect(html).toMatch(/<option[^>]*value="idea"[^>]*selected/);
  expect(html).toContain("[A card](?memory=source)");
  expect(html).toMatch(/type="submit"[^>]*>Save<\/button>/);
  expect(html).not.toContain("Finding tags");
});
