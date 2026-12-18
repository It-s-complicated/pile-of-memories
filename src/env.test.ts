import { expect, it } from "vite-plus/test";
import { variables } from "./env";

const OPTIONAL_VARIABLES = new Set([
  "DATABASE_SSL",
  "MCP_DEV_BYPASS",
  "MCP_OAUTH_ALLOWED_SUBS",
  "MCP_OAUTH_ISSUER",
  "MCP_RESOURCE_URI",
]);

it("rejects missing required variables and blank values", async () => {
  for (const [name, { schema }] of Object.entries(variables)) {
    for (const value of [undefined, "", " "]) {
      if (name === "TYPESAFE_API_KEY" || name === "OPENCODE_API_KEY") {
        expect(await schema["~standard"].validate(value)).toEqual({ value: undefined });
        continue;
      }
      if (OPTIONAL_VARIABLES.has(name) && value === undefined) continue;
      const result = await schema["~standard"].validate(value);
      expect(result.issues, `${name} must reject ${JSON.stringify(value)}`).toBeDefined();
    }
  }
});

it.each([
  [undefined, "false"],
  ["true", "true"],
  ["false", "false"],
])("resolves MCP_DEV_BYPASS=%j to %s", async (value, expected) => {
  const result = await variables.MCP_DEV_BYPASS.schema["~standard"].validate(value);
  expect(result).toEqual({ value: expected });
});

it("rejects trailing slashes on MCP_OAUTH_ISSUER and MCP_RESOURCE_URI", async () => {
  expect(
    (await variables.MCP_OAUTH_ISSUER.schema["~standard"].validate("https://auth.example.test/"))
      .issues,
  ).toBeDefined();
  expect(
    (
      await variables.MCP_RESOURCE_URI.schema["~standard"].validate(
        "https://memories.example.test/api/mcp/",
      )
    ).issues,
  ).toBeDefined();
});

it.each([
  [undefined, "true"],
  ["true", "true"],
  ["false", "false"],
])("resolves DATABASE_SSL=%j to %s", async (value, expected) => {
  const result = await variables.DATABASE_SSL.schema["~standard"].validate(value);
  expect(result).toEqual({ value: expected });
});

it("rejects invalid DATABASE_SSL values instead of defaulting them", async () => {
  const result = await variables.DATABASE_SSL.schema["~standard"].validate("yes");
  expect(result.issues).toBeDefined();
});
