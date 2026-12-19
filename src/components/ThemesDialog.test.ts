import { render } from "svelte/server";
import { expect, it, vi } from "vite-plus/test";
import ThemesDialog from "./ThemesDialog.svelte";

vi.mock("#lib/themes.remote.js", () => ({
  editTheme: { pending: 0 },
  reviewThemes: { pending: 0 },
}));

it("explains how to repair a proposal when a cited memory is no longer available", async () => {
  const id = crypto.randomUUID();
  const source = crypto.randomUUID();
  const theme = {
    id,
    title: "Walking",
    body: "My own **words**",
    status: "active" as const,
    updatedAt: 1,
    cardIds: [],
    excludedIds: [],
    pending: {
      title: "Winter",
      body: `[First snow](?memory=${source})`,
      cardIds: [source],
      proposedAt: 1,
    },
  };
  const html = (
    await render(ThemesDialog, {
      props: {
        cards: [],
        themes: [theme],
        ready: true,
        loadError: false,
        selectedId: id,
        onclose: vi.fn(),
        onhighlight: vi.fn(),
      },
    })
  ).body.replace(/<!--[\s\S]*?-->/g, "");
  expect(html).toContain("<strong>words</strong>");
  expect(html).toMatch(/Edit the proposal to update its\s+citations/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Accept\s*<\/button>/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Keep both\s*<\/button>/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>\s*Edit &(?:amp;)? save\s*<\/button>/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>\s*Keep current\s*<\/button>/);
});
