import { render } from "svelte/server";
import { expect, it } from "vite-plus/test";
import { parseMarkdown } from "#lib/markdown.js";
import MemoryMarkdown from "./MemoryMarkdown.svelte";

async function renderMarkdown(source: string): Promise<string> {
  return (await render(MemoryMarkdown, { props: { parsed: parseMarkdown(source) } })).body.replace(
    /<!--[\s\S]*?-->/g,
    "",
  );
}

it("renders allowed block and inline GFM tokens with memory card conventions", async () => {
  const html = await renderMarkdown(`# Heading

**bold** *em* ~~gone~~ \`a < b\` \\*literal\\*
second line

> quoted *text*

- [x] done
- [ ] todo
  - nested

3. third
4. fourth

---

\`\`\`ts
const x = 1 < 2;
\`\`\``);

  expect(html).toContain("<h3>Heading</h3>");
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("<em>em</em>");
  expect(html).toContain("<del>gone</del>");
  expect(html).toContain("<code>a &lt; b</code>");
  expect(html).toContain("*literal*");
  expect(html).toContain("<br/>");
  expect(html).toContain("<blockquote><p>quoted <em>text</em></p></blockquote>");
  expect(html).toContain(
    '<input type="checkbox" checked="" disabled="" aria-label="Completed"/> done',
  );
  expect(html).toContain('<input type="checkbox" disabled="" aria-label="Not completed"/> todo');
  expect(html).toContain("<ul><li>nested</li></ul>");
  expect(html).toContain('<ol start="3"><li>third</li><li>fourth</li></ol>');
  expect(html).toContain("<hr/>");
  expect(html).toContain("<pre><code>const x = 1 &lt; 2;</code></pre>");
});

it("handles external, internal, and unsafe links safely", async () => {
  const html = await renderMarkdown(
    `[ext](https://example.com "Example") [internal](?memory=abc) [bad](javascript:alert(1))`,
  );

  expect(html).toContain(
    '<a href="https://example.com" title="Example" target="_blank" rel="noopener noreferrer">ext</a>',
  );
  expect(html).toContain('<a href="?memory=abc">internal</a>');
  expect(html).not.toContain("javascript:");
  expect(html).toContain("bad");
});

it("escapes raw HTML and renders unsupported token types as plain text", async () => {
  const html = await renderMarkdown(`<script>alert(1)</script>

![alt](https://example.com/pic.png)`);

  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script>alert(1)&lt;/script>");
  expect(html).not.toContain("<img");
  expect(html).toContain("![alt](https://example.com/pic.png)");
});
