import { defineEnvVars } from "@sveltejs/kit/env";
import * as z from "zod";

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
  OIDC_CLIENT_ID: { schema: z.string().trim().min(1) },
  OIDC_CLIENT_SECRET: { schema: z.string().trim().min(1) },
  OIDC_ISSUER: {
    description:
      "The OpenID Connect provider (Pocket ID) exactly as its discovery document names itself, e.g. https://auth.homelab.einzelmensch.de, without a trailing slash.",
    schema: z.url().refine((value) => !value.endsWith("/"), "must not end with a slash"),
  },
  OPENCODE_API_KEY: { schema: z.string().trim().min(1) },
  TYPESAFE_API_KEY: { schema: z.string().trim().min(1) },
});
