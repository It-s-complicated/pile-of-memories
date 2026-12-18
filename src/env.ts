import { defineEnvVars } from "@sveltejs/kit/env";
import * as z from "zod";

// An unconfigured provider must not prevent the board or capture worker from starting.
const providerKey = z
  .string()
  .trim()
  .optional()
  .transform((key) => key || undefined);

export const variables = defineEnvVars({
  ANALYTICS_FINGERPRINT_KEY: { schema: z.string().trim().min(32) },
  APPROVED_OIDC_SUB: {
    description: "The `sub` (Pocket ID user ID) of the one account allowed to open the board.",
    schema: z.string().trim().min(1),
  },
  BETTER_AUTH_SECRET: { schema: z.string().trim().min(32) },
  BETTER_AUTH_URL: { schema: z.url() },
  DATABASE_CONNECTION_STRING: { schema: z.string().trim().min(1) },
  DATABASE_LISTEN_CONNECTION_STRING: { schema: z.string().trim().min(1) },
  DATABASE_SSL: {
    description:
      "Defaults to true. Set to false only when the database does not serve TLS, such as a database on a private container network.",
    schema: z.enum(["true", "false"]).default("true"),
  },
  MCP_DEV_BYPASS: {
    description:
      "Set to true to allow unauthenticated local /api/mcp requests when MCP_RESOURCE_URI is unset.",
    schema: z.enum(["true", "false"]).default("false"),
  },
  MCP_OAUTH_ALLOWED_SUBS: {
    description: "Optional comma-separated list of JWT `sub` values allowed on /api/mcp.",
    schema: z.string().trim().min(1).optional(),
  },
  MCP_OAUTH_ISSUER: {
    description:
      "Optional OAuth 2.1 authorization server issuer for /api/mcp (defaults to OIDC_ISSUER).",
    schema: z
      .url()
      .refine((value) => !value.endsWith("/"), "must not end with a slash")
      .optional(),
  },
  MCP_RESOURCE_URI: {
    description:
      "Canonical RFC 8707 resource URI for /api/mcp (expected JWT `aud`), e.g. https://memories.homelab.einzelmensch.de/api/mcp.",
    schema: z
      .url()
      .refine((value) => !value.endsWith("/"), "must not end with a slash")
      .optional(),
  },
  OIDC_CLIENT_ID: { schema: z.string().trim().min(1) },
  OIDC_CLIENT_SECRET: { schema: z.string().trim().min(1) },
  OIDC_ISSUER: {
    description:
      "The OpenID Connect provider (Pocket ID) exactly as its discovery document names itself, e.g. https://auth.homelab.einzelmensch.de, without a trailing slash.",
    schema: z.url().refine((value) => !value.endsWith("/"), "must not end with a slash"),
  },
  OPENCODE_API_KEY: { schema: providerKey },
  TYPESAFE_API_KEY: { schema: providerKey },
});
