import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { captureInputSchema } from "./card";
import { clearSharedMemoryFields, getSharedMemoryBody } from "./shared-memory";

const destination = "https://app.test/?action=new-memory&tag=a&tag=b&empty=#top";
const limit = 8_000;
const parts = fc.array(fc.constantFrom("50%", "a+b", "#", " & ", "🌊", "読書", "\n", "%2F"), {
  maxLength: 10,
});

// Different Android senders put the link in text, the URL field, or both.
// The whole draft must survive opening, even when it needs shortening to save.
oracleProperty({
  id: "capture.share",
  owns: ["src/lib/shared-memory.ts", "src/lib/card.ts#captureInputSchema"],
  law: {
    statement:
      "Keep each link once, clear private fields and accept drafts up to 8,000 characters.",
    authority: "README.md, Receive shared text and links",
    limits:
      "GET launches through capture validation. Boundary drafts use only single-unit characters.",
  },
  histories: {
    arbitrary: fc.record({
      content: fc.oneof(
        { weight: 5, arbitrary: fc.record({ parts }) },
        fc.record({ length: fc.constantFrom(limit - 1, limit, limit + 1) }),
      ),
      item: fc.nat(),
      withTitle: fc.boolean(),
      transport: fc.constantFrom("url", "text", "both", "markdown", "distinct", "link only"),
    }),
    states: ["redundant link", "at limit", "over limit"],
    constructed: [
      {
        name: "shared twice",
        enters: ["redundant link", "at limit"],
        build: (base) => ({ ...base, transport: "both", content: { length: limit } }),
      },
      {
        name: "a different link takes the draft over the limit",
        enters: ["over limit"],
        build: (base) => ({ ...base, transport: "distinct", content: { length: limit + 1 } }),
      },
    ],
    runs: 40,
    fixedSeeds: [42],
  },
  resolve({ content, item, transport, withTitle }) {
    const url = `https://example.test/a%2Fb?item=${item}&q=a+b#here`;
    const prefix = withTitle ? "Book club\n\n" : "";
    const link = transport === "markdown" ? `[Article](${url})` : url;
    // A longer URL with the same prefix is a different destination.
    const other = transport === "distinct" ? `\n\n${url}-elsewhere` : "";
    // At the boundary, count characters that occupy one UTF-16 unit so the
    // browser's maxlength and the server's code point limit agree.
    const note =
      "length" in content
        ? "x".repeat(content.length - prefix.length - other.length - link.length - 2)
        : `Read ${content.parts.join("")} later`;
    const message = note + other;
    const text = `${message}\n\n${link}`;
    return {
      url,
      transport,
      withTitle,
      text: transport === "url" || transport === "distinct" ? message : text,
      draft: prefix + (transport === "link only" ? url : text),
    };
  },
  reached: ({ transport, draft }) => [
    ...(transport === "both" || transport === "markdown" ? ["redundant link"] : []),
    ...(draft.length === limit ? ["at limit"] : []),
    ...(draft.length > limit ? ["over limit"] : []),
  ],
  model: ({ draft }) => ({ draft, location: destination }),
  driver({ url, transport, text, withTitle }, observe) {
    const launch = new URL(destination);
    const params = launch.searchParams;
    if (withTitle) params.set("share_title", " Book club ");
    if (transport !== "link only") {
      params.set("share_text", text);
      params.append("share_text", "ignore repeated field");
    }
    if (transport !== "text") params.set("share_url", url);
    const received = new URL(launch.href);
    let body;
    try {
      body = getSharedMemoryBody(received.searchParams);
      clearSharedMemoryFields(received);
    } catch (error) {
      observe("open", String(error));
      return;
    }
    observe("open", { draft: body, location: received.href });
    const input = { id: "12345678-0000-4000-8000-000000000001", body, position: { x: 0, y: 0 } };
    observe("save", captureInputSchema.safeParse(input).success);
    clearSharedMemoryFields(received);
    observe("reopen", {
      draft: getSharedMemoryBody(received.searchParams),
      location: received.href,
    });
  },
  check: (_, trace, expected) =>
    differs("open", "share", trace[0]?.value, expected) ??
    differs("save", "capture limit", trace[1]?.value, expected.draft.length <= limit) ??
    differs("reopen", "consumed share", trace[2]?.value, { draft: null, location: destination }) ??
    pass,
  calibrations: [
    {
      name: "shared URL appended a second time",
      history: { constructed: "shared twice" },
      law: "share",
      corrupt: ([first, ...rest], { draft, url }) => [
        { ...first, value: { draft: draft + "\n\n" + url, location: destination } },
        ...rest,
      ],
    },
    {
      name: "an oversized draft can be submitted",
      history: { constructed: "a different link takes the draft over the limit" },
      law: "capture limit",
      corrupt: ([open, save, reopen]) => [open, { ...save, value: true }, reopen],
    },
  ],
});
