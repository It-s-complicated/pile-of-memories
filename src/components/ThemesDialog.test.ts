import { render } from "svelte/server";
import { expect, it, vi } from "vite-plus/test";
import ThemesDialog from "./ThemesDialog.svelte";

vi.mock("#lib/themes.remote.js", () => ({
  editTheme: { pending: 0 },
  reviewThemes: { pending: 0 },
}));

async function renderProposal(cardsReady: boolean) {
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
  return (
    await render(ThemesDialog, {
      props: {
        cards: [],
        cardsReady,
        themes: [theme],
        ready: true,
        loadError: false,
        selectedId: id,
        onclose: vi.fn(),
        onhighlight: vi.fn(),
      },
    })
  ).body.replace(/<!--[\s\S]*?-->/g, "");
}

it("waits for the card list before treating a proposal source as missing", async () => {
  const html = await renderProposal(false);
  expect(html).toContain("Waiting for the latest memories");
  expect(html).not.toContain("no longer linked or available");
  expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Edit &(?:amp;)? save\s*<\/button>/);
});

it("explains how to repair a proposal when a cited memory is no longer available", async () => {
  const html = await renderProposal(true);
  expect(html).toContain("<strong>words</strong>");
  expect(html).toMatch(/Edit the proposal to update its\s+citations/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Accept\s*<\/button>/);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*Keep both\s*<\/button>/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>\s*Edit &(?:amp;)? save\s*<\/button>/);
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>\s*Keep current\s*<\/button>/);
});
