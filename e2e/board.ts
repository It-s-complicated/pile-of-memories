import { fork } from "node:child_process";
import { once } from "node:events";
import { expect, test as base, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

// The board is a single shared dataset. A fresh browser context alone would
// leave saves behind for later tests, other browsers and retries.
export const test = base.extend<{ other: Page }>({
  baseURL: async ({ browserName }, use, { parallelIndex }) => {
    const port = Number(process.env.UI_TEST_PORT ?? 5191) + parallelIndex;
    const server = fork(new URL("./server.ts", import.meta.url), {
      env: { UI_TEST_PORT: String(port) },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const exited = once(server, "exit");
    try {
      const [origin] = await Promise.race([once(server, "message"), exited]);
      if (typeof origin !== "string")
        throw new Error(`Could not start ${browserName} board on port ${port}`);
      await use(origin);
    } finally {
      if (server.connected) server.disconnect();
      await exited;
    }
  },
  // Two boards' live streams would exhaust a single HTTP/1 connection pool.
  other: async ({ browser, baseURL }, use) => {
    const page = await browser.newPage({ baseURL });
    await page.route(
      (url) => url.origin !== baseURL,
      (route) => route.abort(),
    );
    await use(page);
    await page.close();
  },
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
