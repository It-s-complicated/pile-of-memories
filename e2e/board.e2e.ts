import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { review, signIn, test } from "./board.ts";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

function draft(page: Page) {
  return page.getByRole("textbox", { name: "What do you want to remember?" });
}

async function checkDock(page: Page) {
  const dock = page.getByRole("group", { name: "Browse and capture" });
  const { width, height } = page.viewportSize()!;
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
    "Page width",
  ).toBeLessThanOrEqual(width);
  expect((await dock.boundingBox())!.y, "Dock in the lower half").toBeGreaterThan(height / 2);
  for (const name of ["Board", "List", "Filters", "Themes", "New memory"]) {
    const target = dock.getByRole("button", { name, exact: true });
    await expect(target).toBeInViewport({ ratio: 1 });
    await target.tap({ trial: true });
    const { width, height } = (await target.boundingBox())!;
    expect(Math.min(width, height), `${name} touch target in CSS pixels`).toBeGreaterThanOrEqual(
      44,
    );
  }
}

// A phone keyboard can shrink just the visual viewport, leaving 100dvh unchanged.
async function checkKeyboard(page: Page, name: string, ...controls: Locator[]) {
  const height = 400;
  await page.evaluate((height) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: height, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  }, height);
  for (const control of controls) {
    await expect(control).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => control.evaluate((el) => el.getBoundingClientRect().bottom), {
        message: `${String(control)} should be above the keyboard`,
      })
      .toBeLessThanOrEqual(height);
    await control.tap({ trial: true });
  }
  await review(page, name, height);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
}

test.describe("Phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("one tap from Board opens a focused editor above the keyboard", async ({ page }) => {
    await signIn(page);
    await expect(page.getByRole("article", { name: "Memory: Lantern ferry" })).toContainText(
      "After dark",
    );
    await checkDock(page);
    await review(page, "Phone board");
    await button(page, "New memory").tap();
    await expect(draft(page)).toBeFocused();
    await expect(page).toHaveURL("/?action=new-memory");
    await draft(page).fill("The tide came in during the last song.");
    await checkKeyboard(
      page,
      "Capture above the keyboard",
      draft(page),
      button(page, "Cancel"),
      button(page, "Save"),
    );
    await button(page, "Cancel").tap();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(button(page, "Board")).toHaveAttribute("aria-pressed", "true");
  });

  test("one tap from List keeps an offline draft and retry saves it once", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await signIn(page);
    await button(page, "List").tap();
    const list = page.getByRole("region", { name: "Memory list" });
    await expect(list.getByRole("listitem")).toHaveCount(4);
    await checkDock(page);
    await review(page, "Phone list");
    const last = list.getByRole("listitem").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    const dock = page.getByRole("group", { name: "Browse and capture" });
    expect(
      await last.evaluate((el) => el.getBoundingClientRect().bottom),
      "Last row above the dock",
    ).toBeLessThanOrEqual((await dock.boundingBox())!.y);
    await button(page, "New memory").tap();
    await expect(draft(page)).toBeFocused();
    const text = "Idea for a moonlit crossing";
    await draft(page).fill(text);
    await context.setOffline(true);
    await button(page, "Save").tap();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "Connect to the internet",
    );
    await expect(draft(page)).toHaveValue(text);
    await context.setOffline(false);
    await button(page, "Save").tap();
    await expect(page.getByText("Memory saved", { exact: true })).toBeVisible();
    await expect(list.getByRole("listitem").filter({ hasText: text })).toHaveCount(1);
    await page.reload();
    await expect(page.getByRole("article", { name: `Idea: ${text}` })).toHaveCount(1);
    const snapshot = await (await page.request.get("/export")).json();
    expect(snapshot.memories).toHaveLength(5);
    expect(snapshot.memories).toContainEqual(expect.objectContaining({ body: text }));
    expect(snapshot.pendingMemories).toEqual([]);
  });

  test("shared text survives sign-in and leaves no draft in history", async ({ page }) => {
    const share = new URLSearchParams({
      action: "new-memory",
      share_title: "Harbour timetable",
      share_text: "Look up the last ferry",
      share_url: "https://example.test/tides",
    });
    await signIn(page, `/?${share}`);
    await expect(draft(page)).toHaveValue(
      "Harbour timetable\n\nLook up the last ferry\n\nhttps://example.test/tides",
    );
    await expect(page).toHaveURL("/?action=new-memory");
    await draft(page).fill("Edited timetable");
    await page.goBack();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.goForward();
    await expect(draft(page)).toHaveValue("");
  });

  test("overlapping active themes, search and tags stay in sync across views", async ({ page }) => {
    await signIn(page);
    await button(page, "Themes").tap();
    const choices = page.getByRole("group", { name: "Filter by theme" });
    await expect(choices.getByRole("checkbox")).toHaveCount(2);
    await choices.getByRole("checkbox", { name: /On the water/ }).tap();
    const night = choices.getByRole("checkbox", { name: /After dark/ });
    await night.tap();
    await expect(button(page, "Show 3 memories")).toBeVisible();
    await review(page, "Overlapping themes");
    await night.tap();
    await button(page, "Show 2 memories").tap();
    await button(page, "List").tap();
    const rows = page.getByRole("region", { name: "Memory list" }).getByRole("listitem");
    await expect(rows).toHaveCount(2);
    const ferry = rows.filter({ hasText: "Lantern ferry" });
    await expect(ferry).toContainText("On the water");
    await expect(ferry).toContainText("+1");
    await expect(rows.filter({ hasText: "Pocket tide map" })).toBeVisible();
    await page.getByRole("searchbox").fill("lantern");
    await expect(rows).toHaveCount(1);
    await button(page, "Board").tap();
    await button(page, "Filters").tap();
    const search = page.getByRole("searchbox", { name: "Search memories" });
    await expect(search).toHaveValue("lantern");
    await search.fill("ferry");
    await checkKeyboard(
      page,
      "Filters above the keyboard",
      search,
      button(page, "Clear all"),
      button(page, "Show 2 memories"),
    );
    await page.getByRole("checkbox", { name: "Walks" }).tap();
    await button(page, "Show 1 memory").tap();
    await button(page, "List").tap();
    await expect(search).toHaveValue("ferry");
    await expect(rows).toHaveCount(1);
    await expect(ferry).toBeVisible();
    await page.reload();
    await button(page, "List").tap();
    await expect(search).toHaveValue("");
    await expect(rows).toHaveCount(1);
    await expect(ferry).toBeVisible();
    await button(page, "Clear filters").tap();
    await expect(rows).toHaveCount(4);
    await expect(search).toHaveValue("");
  });
});

test("repeated Escape during a failed save leaves the draft visible for retry", async ({
  page,
}) => {
  await signIn(page);
  await button(page, "List").click();
  await button(page, "New memory").click();
  const text = "Lanterns on the breakwater";
  await draft(page).fill(text);

  const pending = Promise.withResolvers<Route>();
  const interception = await page.route("**/*", (route, request) => {
    if (request.method() !== "POST") return route.fallback();
    pending.resolve(route);
  });
  await button(page, "Save").click();
  const save = await pending.promise;
  // Give the browser a frame to process each native dialog close request.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Escape");
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await save.abort();
  await interception.dispose();

  const dialog = page.getByRole("dialog", { name: "New memory" });
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(draft(page)).toHaveValue(text);
  await expect(draft(page)).toBeEditable();
  await button(page, "Save").click();
  await expect(dialog).toBeHidden();
  const list = page.getByRole("region", { name: "Memory list" });
  await expect(list.getByRole("listitem").filter({ hasText: text })).toHaveCount(1);
});

for (const action of ["Cancel", "Save"]) {
  test(`${action} and a quick Escape close only the editor`, async ({ page }) => {
    await signIn(page, "/?previous");
    await expect(button(page, "New memory")).toBeVisible();
    await page.goto("/");
    await button(page, "List").click();
    await button(page, "New memory").click();
    const text = "Low tide at the lighthouse";
    await draft(page).fill(text);

    // Request the same dismissal as Escape while the first Back is underway.
    const dialog = page.getByRole("dialog", { name: "New memory" });
    await dialog.evaluate((editor: HTMLDialogElement) => {
      window.navigation.addEventListener("navigate", () => editor.requestClose(), { once: true });
    });
    await button(page, action).click();
    await expect(dialog).toBeHidden();
    await page.goForward();
    await expect(draft(page)).toHaveValue("");
    await page.goBack();
    await expect(page).toHaveURL("/");
    const list = page.getByRole("region", { name: "Memory list" });
    await expect(list).toBeVisible();
    await expect(list.getByRole("listitem").filter({ hasText: text })).toHaveCount(
      action === "Save" ? 1 : 0,
    );
  });
}

test("a published capture pans only the saving tab and leaves the other editor open", async ({
  page,
  other,
}) => {
  await signIn(page);
  const ferry = page.getByRole("article", { name: "Memory: Lantern ferry" });
  await expect(ferry).toBeInViewport();
  const before = (await ferry.boundingBox())!;

  await signIn(other);
  const otherFerry = other.getByRole("article", { name: "Memory: Lantern ferry" });
  await expect(otherFerry).toBeInViewport();
  const readingAt = (await otherFerry.boundingBox())!;
  await otherFerry.getByRole("button", { name: "Edit" }).click();
  const editor = other.getByRole("dialog");
  await expect(editor).toBeVisible();

  // Sketches places the new note near Pocket tide map, off the initial screen.
  const text = "Sketches for a new tide chart";
  await button(page, "New memory").click();
  await draft(page).fill(text);
  await button(page, "Save").click();
  const note = { name: `Note: ${text}` };
  await expect(page.getByRole("article", note)).toBeInViewport({ ratio: 1 });
  await expect(ferry).not.toBeInViewport();
  expect((await ferry.boundingBox())!.width).toBeCloseTo(before.width);

  await expect(other.getByRole("article", { ...note, includeHidden: true })).toBeVisible();
  await expect(editor).toBeVisible();
  await other.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(other.getByRole("article", note)).not.toBeInViewport({ ratio: 1 });
  expect(await otherFerry.boundingBox()).toMatchObject({
    x: readingAt.x,
    y: readingAt.y,
    width: readingAt.width,
  });
});

test("keyboard Locate reveals and focuses the match, Clear and Escape return focus", async ({
  page,
}) => {
  await signIn(page);
  const card = page.getByRole("article", { name: "Idea: Pocket tide map" });
  await expect(card).toBeVisible();
  await expect(card).not.toBeInViewport();
  const originalWidth = (await card.boundingBox())!.width;
  await review(page, "Desktop board");
  await button(page, "List").press("Enter");
  await page.getByRole("searchbox").fill("tide");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "Sort memories" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(button(page, "Locate on board")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button(page, "Locate on board")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport({ ratio: 1 });
  expect((await card.boundingBox())!.width, "Locate preserves zoom").toBeCloseTo(originalWidth);
  await button(page, "Clear filters").press("Enter");
  await expect(button(page, "Filters")).toBeFocused();
  await button(page, "New memory").press("Enter");
  await expect(draft(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "New memory")).toBeFocused();
});

async function manage(page: Page, name: "Tags & topics" | "Living Themes") {
  await signIn(page);
  await button(page, "Board tools").click();
  await button(page, name).click();
  await expect(page.getByRole("dialog", { name })).toBeVisible();
}

test("Escape backs out of a deletion without losing the edit and returns to Board tools", async ({
  page,
}) => {
  await signIn(page);
  const tools = button(page, "Board tools");
  await tools.press("Enter");
  await button(page, "Tags & topics").press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Walks$/i }).press("Enter");
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Night walks");
  await button(page, "Delete").press("Enter");
  await expect(button(page, "Delete permanently")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(button(page, "Delete")).toBeFocused();
  await expect(name).toHaveValue("Night walks");
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", { name: /^Walks$/i })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(tools).toBeFocused();
});

test("a tag removed in a second session cannot be deleted twice or recreated by saving a draft", async ({
  page,
  other,
}) => {
  await manage(page, "Tags & topics");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Walks$/i }).click();
  const name = dialog.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Night walks");
  await button(page, "Delete").click();
  await expect(dialog).toContainText("2 memories");
  await manage(other, "Tags & topics");
  await other
    .getByRole("dialog")
    .getByRole("button", { name: /^Walks$/i })
    .click();
  await button(other, "Delete").click();
  await button(other, "Delete permanently").click();
  await expect(other.getByRole("dialog").getByRole("status")).toContainText("Deleted");
  await expect(dialog.getByRole("alert")).toContainText("removed");
  await expect(button(page, "Delete permanently")).toBeDisabled();
  await button(page, "Back").click();
  await expect(name).toHaveValue("Night walks");
  await expect(button(page, "Save changes")).toBeDisabled();
});

test("review a merge, go back and keep one existing tag on every affected memory", async ({
  page,
}) => {
  await manage(page, "Tags & topics");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /^Walks$/i })).toBeVisible();
  await review(page, "Tag catalog");
  await button(page, "Merge tags").click();
  const walks = dialog.getByRole("checkbox", { name: /Walks/ });
  await walks.check();
  const search = dialog.getByRole("searchbox", { name: "Find tags to replace" });
  await search.fill("job");
  await expect(walks).toBeHidden();
  await dialog.getByRole("checkbox", { name: /Job/ }).check();
  await search.clear();
  await expect(walks).toBeChecked();
  const target = dialog.getByRole("combobox", { name: "Merge into" });
  await target.selectOption({ label: "Project" });
  const preview = dialog.getByRole("region", { name: "Live preview" });
  await expect(preview).toContainText("Walks");
  await expect(preview).toContainText("Project");
  await review(page, "Preview replacements");
  await button(page, "Review merge").click();
  await expect(dialog).toContainText("Walks");
  await expect(dialog).toContainText("Job");
  await expect(dialog).toContainText("Project");
  await expect(dialog).toContainText("archived");
  await review(page, "Review tag merge");
  await button(page, "Back").click();
  await expect(target.getByRole("option", { selected: true })).toHaveText("Project");
  await expect(walks).toBeChecked();
  await button(page, "Review merge").click();
  await button(page, "Merge tags").click();
  await expect(dialog.getByRole("status")).toContainText("Project");
  await expect(dialog.getByRole("button", { name: /^Walks$/i })).toHaveCount(0);
  const snapshot = await (await page.request.get("/export")).json();
  expect(snapshot.tags).not.toContain("Walks");
  expect(snapshot.tags).not.toContain("Job");
  for (const title of ["Lantern ferry", "Night market"]) {
    expect(snapshot.memories).toContainEqual(expect.objectContaining({ title, tags: ["Project"] }));
  }
});

test("retry a conflicting topic merge with the selected source and new description intact", async ({
  page,
}) => {
  await manage(page, "Tags & topics");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Topics/ }).click();
  await button(page, "Merge topics").click();
  await dialog.getByRole("checkbox", { name: /Sketches/ }).check();

  const name = dialog.getByRole("textbox", { name: "New topic name" });
  const description = dialog.getByRole("textbox", { name: "Enrichment description" });
  await name.fill("Walks");
  await description.fill("Maps of the tide and the shoreline.");
  await button(page, "Review merge").click();
  await button(page, "Merge topics").click();
  await expect(dialog.getByRole("alert")).toContainText("name is taken");
  await expect(description).toHaveValue("Maps of the tide and the shoreline.");
  await name.fill("Tide charts");
  await expect(dialog.getByRole("alert")).toBeHidden();
  await button(page, "Review merge").click();
  await expect(dialog).toContainText("Sketches");
  await button(page, "Merge topics").click();
  await expect(dialog.getByRole("status")).toContainText("Tide charts");
  const snapshot = await (await page.request.get("/export")).json();
  expect(snapshot.labels).toContainEqual(
    expect.objectContaining({
      name: "Tide charts",
      kind: "topic",
      description: "Maps of the tide and the shoreline.",
    }),
  );
  expect(snapshot.memories).toContainEqual(
    expect.objectContaining({ title: "Pocket tide map", topics: ["Tide charts"] }),
  );
});

test("renaming a theme keeps both original memories when card updates lag", async ({
  page,
  other,
}) => {
  await signIn(other);
  const market = other.getByRole("article", { name: "Note: Night market" });
  await market.getByRole("button", { name: "Edit" }).click();
  await button(other, "Archive").click();
  await button(other, "Board tools").click();
  await other.getByRole("button", { name: /Archive 1/ }).click();

  // Playwright routes can pause a request, but not updates on an open stream.
  // Let the first snapshot through, then hold card updates while themes stay live.
  const resume = Promise.withResolvers<void>();
  let paused = false;
  await page.exposeFunction("waitForCards", () => (paused ? resume.promise : undefined));
  await page.addInitScript(() => {
    const request = window.fetch;
    window.fetch = async (...args) => {
      const response = await request(...args);
      if (!response.url.endsWith("/getLiveCards") || !response.body) return response;
      const body = response.body.pipeThrough(
        new TransformStream({
          async transform(chunk, controller) {
            await (window as typeof window & { waitForCards(): Promise<void> }).waitForCards();
            controller.enqueue(chunk);
          },
        }),
      );
      return new Response(body, response);
    };
  });

  await manage(page, "Living Themes");
  const dialog = page.getByRole("dialog");
  await button(page, "After dark").click();
  await expect(dialog).toContainText("Linked memories · 1");
  paused = true;
  await button(other, "Restore").click();
  await expect(dialog).toContainText("Linked memories · 2");
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Title" }).fill("Harbour nights");
  await expect(dialog.getByRole("checkbox", { name: /Night market/ })).toBeHidden();
  resume.resolve();
  await expect(dialog.getByRole("checkbox", { name: /Lantern ferry/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Night market/ })).toBeChecked();
  await button(page, "Save theme").click();
  await expect(dialog.getByRole("heading", { name: "Harbour nights" })).toBeVisible();
  await button(page, "Show on board").click();
  await button(page, "List").click();
  const rows = page.getByRole("region", { name: "Memory list" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Lantern ferry" })).toBeVisible();
  await expect(rows.filter({ hasText: "Night market" })).toBeVisible();
});

test("compare a proposed update, keep the current theme and reopen it from the board", async ({
  page,
}) => {
  await manage(page, "Living Themes");
  const dialog = page.getByRole("dialog");
  await button(page, "Review themes").click();
  await expect(dialog).toContainText("OpenCode");
  await button(page, "Request proposals").click();
  await expect(dialog.getByRole("status")).toContainText("proposal");
  await review(page, "Theme catalog");
  await button(page, "After dark").click();
  await expect(dialog).toContainText("another perspective");
  await expect(dialog).toContainText("Added");
  await review(page, "Compare theme update");
  await button(page, "Keep current").click();
  await expect(dialog).not.toContainText("another perspective");
  await expect(dialog.getByRole("button", { name: "Edit", exact: true })).toBeEnabled();
  await button(page, "Done").click();
  await expect(dialog).toBeHidden();
  await button(page, "Themes").click();
  await button(page, "Read After dark").click();
  await expect(dialog.getByRole("heading", { name: "After dark" })).toBeVisible();
  await expect(dialog).not.toContainText("another perspective");
  await button(page, "Show on board").click();
  await button(page, "List").click();
  await expect(page.getByRole("region", { name: "Memory list" }).getByRole("listitem")).toHaveCount(
    2,
  );
});

test.describe("Phone management", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("correct a duplicate name and move an assigned topic to tags", async ({ page }) => {
    await manage(page, "Tags & topics");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /^Topics/ }).tap();
    await dialog.getByRole("searchbox", { name: "Find topics" }).fill("sket");
    await dialog.getByRole("button", { name: /^Sketches$/i }).tap();
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toHaveValue("Sketches");
    await name.fill("Walks");
    await dialog.getByRole("combobox", { name: "Type" }).selectOption("tag");
    const description = dialog.getByRole("textbox", { name: "Enrichment description" });
    await description.fill("Hand-drawn maps and plans.");
    await checkKeyboard(
      page,
      "Edit topic above keyboard",
      description,
      button(page, "Cancel"),
      button(page, "Save changes"),
    );
    await button(page, "Preview").tap();
    await button(page, "Save changes").tap();
    await expect(dialog.getByRole("alert")).toContainText("already exists");
    await expect(name).toBeVisible();
    await expect(description).toHaveValue("Hand-drawn maps and plans.");
    await name.fill("Drawings");
    await expect(dialog.getByRole("alert")).toBeHidden();
    await button(page, "Preview").tap();
    const preview = dialog.getByRole("region", { name: "Live preview" });
    await expect(preview).toContainText("Sketches");
    await expect(preview).toContainText("Draft tag");
    await expect(preview).toContainText("Drawings");
    await review(page, "Preview topic conversion");
    await button(page, "Edit fields").tap();
    await expect(name).toHaveValue("Drawings");
    await button(page, "Save changes").tap();
    await expect(dialog.getByRole("button", { name: /^Drawings$/i })).toBeVisible();
    const snapshot = await (await page.request.get("/export")).json();
    expect(snapshot.memories).toContainEqual(
      expect.objectContaining({ title: "Pocket tide map", tags: ["Drawings"], topics: [] }),
    );
  });

  test("cite a memory in a new theme, recover from a failed save and read it again", async ({
    page,
    context,
  }) => {
    await manage(page, "Living Themes");
    const dialog = page.getByRole("dialog");
    await button(page, "New theme").tap();
    await dialog.getByRole("textbox", { name: "Title" }).fill("Harbour notes");
    const body = dialog.getByRole("textbox", { name: /Synthesis/ });
    await body.fill("A crossing at dusk.");
    const findMemory = dialog.getByRole("searchbox", { name: "Find memories" });
    await findMemory.fill("ferry");
    await findMemory.press("Enter");
    await expect(findMemory).toBeVisible();
    await button(page, "Cite Lantern ferry").tap();
    await expect(dialog.getByRole("checkbox", { name: "Lantern ferry" })).toBeChecked();
    await expect(body).toHaveValue(/A crossing at dusk.*Lantern ferry/);
    await review(page, "Select and cite a memory");
    await button(page, "Preview").tap();
    const preview = dialog.getByRole("region", { name: "Live preview" });
    await expect(preview).toContainText("A crossing at dusk.");
    await expect(preview.getByRole("link", { name: "Lantern ferry" })).toHaveCount(2);
    await context.setOffline(true);
    await button(page, "Save theme").tap();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(body).toBeVisible();
    await expect(body).toHaveValue(/Lantern ferry/);
    await context.setOffline(false);
    await button(page, "Save theme").tap();
    await expect(dialog.getByRole("heading", { name: "Harbour notes" })).toBeVisible();
    await expect(dialog.getByText("A crossing at dusk.", { exact: false })).toBeVisible();
    await button(page, "All themes").tap();
    await dialog.getByRole("searchbox", { name: "Find themes" }).fill("crossing");
    await expect(button(page, "Harbour notes")).toBeVisible();
    await expect(button(page, "After dark")).toHaveCount(0);
  });
});

test("the rendered theme and links follow the draft while editing", async ({ page }) => {
  await manage(page, "Living Themes");
  await button(page, "After dark").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  const preview = dialog.getByRole("region", { name: "Live preview" });
  await dialog.getByRole("textbox", { name: /Synthesis/ }).fill("It began with **lanterns**.");
  await button(page, "Cite Kitchen radio").click();
  await dialog.getByRole("textbox", { name: "Title" }).fill("After dark at the harbour");
  await expect(preview.getByRole("heading", { name: "After dark at the harbour" })).toBeVisible();
  await expect(preview).toContainText("It began with lanterns.");
  await expect(preview).toContainText("Linked memories · 3");
  await review(page, "Live theme preview");
  await button(page, "Cancel").click();
  await expect(dialog.getByRole("heading", { name: "After dark", exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("Kitchen radio");
});

test("reverting an exploration question keeps the earlier reflection after a newer request finishes", async ({
  page,
}) => {
  await signIn(page);
  const card = page.getByRole("article", { name: "Memory: Lantern ferry" });
  await card.getByRole("button", { name: "Explore", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Follow a thought" });
  const question = dialog.getByRole("textbox", { name: /What would you like to explore\?/ });

  await button(page, "Reflect on this card").click();
  await expect(dialog.getByRole("button", { name: "Save as new card" })).toBeVisible();
  await expect(dialog).toContainText("Mock idea: Lantern ferry");

  const pending = Promise.withResolvers<Route>();
  const completed = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().includes("reflectOnCards"),
  );
  const interception = await page.route("**/*", (route, request) => {
    if (request.method() !== "POST" || !request.url().includes("reflectOnCards")) {
      return route.fallback();
    }
    pending.resolve(route);
  });

  await question.fill("Second question");
  await button(page, "Reflect on this card").click();
  const route = await pending.promise;

  // Return to the original question before the newer reflection settles.
  await question.fill("");
  await expect(dialog.getByRole("button", { name: "Save as new card" })).toBeVisible();

  await route.continue();
  await completed;
  await interception.dispose();

  await expect(dialog.getByRole("button", { name: "Save as new card" })).toBeVisible();
  await expect(dialog).toContainText("Mock idea: Lantern ferry");
  await expect(dialog).not.toContainText("Second question");
});
