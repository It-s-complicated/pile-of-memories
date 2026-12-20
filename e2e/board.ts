import { expect, test as base, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { withBoard } from "./with-board.ts";

export const test = base.extend({
  baseURL: async ({ browserName }, use, { parallelIndex }) =>
    withBoard(browserName, use, parallelIndex),
  context: async ({ context, baseURL }, use) => {
    await context.route(
      (url) => url.origin !== baseURL,
      (route) => route.abort(),
    );
    await use(context);
  },
});

export async function signIn(page: Page, path = "/") {
  await page.goto(path);
  await page.getByRole("button", { name: "Continue with Pocket ID" }).click();
}

export async function review(page: Page, name: string, height?: number) {
  await test.info().attach(name, {
    body: await page.screenshot({
      animations: "disabled",
      clip: height ? { x: 0, y: 0, width: page.viewportSize()!.width, height } : undefined,
    }),
    contentType: "image/png",
  });
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const issues = violations.flatMap(({ id, helpUrl, nodes }) =>
    nodes.map(({ target, failureSummary }) => ({ id, target, failureSummary, helpUrl })),
  );
  expect.soft(issues, `Accessibility of ${name}`).toEqual([]);
}
