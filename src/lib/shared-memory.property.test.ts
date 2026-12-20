import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { clearSharedMemoryFields, getSharedMemoryBody } from "./shared-memory";

const destination = "https://app.test/?action=new-memory&tag=a&tag=b#top";

// Different Android senders put the link in text, the URL field, or both.
// Each transport below starts with the same intended Markdown draft.
oracleProperty({
  id: "capture.share",
  owns: ["src/lib/shared-memory.ts"],
  law: {
    statement: "Preserve the draft exactly once and remove only the private share fields.",
    authority: "README.md, Receive shared text and links",
    limits: "GET launches with one HTTPS link, a nonempty message and no files.",
  },
  histories: {
    arbitrary: fc.record({
      parts: fc.array(fc.constantFrom("50%", "a+b", "#", " & ", "🌊", "読書", "\n", "%2F"), {
        maxLength: 10,
      }),
      item: fc.nat(),
      withTitle: fc.boolean(),
      transport: fc.constantFrom("url", "text", "both", "markdown"),
    }),
    states: ["redundant link"],
    constructed: [
      {
        name: "shared twice",
        enters: ["redundant link"],
        build: (base) => ({ ...base, transport: "both" }),
      },
    ],
    runs: 40,
    fixedSeeds: [42],
  },
  resolve({ parts, item, transport, withTitle }) {
    const message = `Read ${parts.join("")} later`;
    const url = `https://example.test/a%2Fb?item=${item}&q=a+b#here`;
    const link = transport === "markdown" ? `[Article](${url})` : url;
    const text = `${message}\n\n${link}`;
    return {
      message,
      url,
      transport,
      withTitle,
      text,
      draft: withTitle ? "Book club\n\n" + text : text,
    };
  },
  reached: ({ transport }) =>
    transport === "both" || transport === "markdown" ? ["redundant link"] : [],
  model: ({ draft }) => ({ draft, location: destination }),
  driver({ message, url, transport, text, withTitle }, observe) {
    const launch = new URL(destination);
    const params = launch.searchParams;
    if (withTitle) params.set("share_title", " Book club ");
    params.set("share_text", transport === "url" ? message : text);
    if (transport !== "text") params.set("share_url", url);
    params.append("share_text", "ignore repeated field");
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
  },
  check: (_, trace, expected) => differs("open", "share", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "shared URL appended a second time",
      history: { constructed: "shared twice" },
      law: "share",
      corrupt: ([first], { draft, url }) => [
        { ...first, value: { draft: draft + "\n\n" + url, location: destination } },
      ],
    },
  ],
});
