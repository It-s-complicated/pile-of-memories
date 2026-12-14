import {
  APPROVED_OIDC_SUB,
  BETTER_AUTH_SECRET,
  BETTER_AUTH_URL,
  DATABASE_CONNECTION_STRING,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_ISSUER,
} from "$app/env/private";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins";
import { Pool } from "pg";
import { isApprovedAccount, OIDC_PROVIDER_ID } from "./auth-policy";
import { databaseSsl } from "./database-options.js";

const pool = new Pool({
  connectionString: DATABASE_CONNECTION_STRING,
  max: 2,
  ssl: databaseSsl ? { rejectUnauthorized: false } : false,
});

export const auth = betterAuth({
  appName: "Pile of Memories",
  baseURL: BETTER_AUTH_URL,
  secret: BETTER_AUTH_SECRET,
  database: pool,
  plugins: [
    // Pocket ID, the shared passkey OpenID Connect provider. Discovery supplies the endpoints,
    // issuer and JWKS: the callback's RFC 9207 `iss` must match, and the ID token is verified
    // (signature, issuer, audience, nonce). PKCE is S256. Callback:
    // <BETTER_AUTH_URL>/api/auth/callback/pocket-id
    genericOAuth({
      config: [
        {
          providerId: OIDC_PROVIDER_ID,
          name: "Pocket ID",
          clientId: OIDC_CLIENT_ID,
          clientSecret: OIDC_CLIENT_SECRET,
          discoveryUrl: `${OIDC_ISSUER}/.well-known/openid-configuration`,
          pkce: true,
          // Better Auth needs an email for the user row.
          scopes: ["openid", "profile", "email"],
          // First and last name are optional in Pocket ID; the user row needs a name.
          mapProfileToUser: (profile) => ({
            name: [profile.name, profile.preferred_username, profile.email].find(
              (value): value is string => typeof value === "string" && value.trim() !== "",
            ),
          }),
        },
      ],
    }),
  ],
  account: {
    encryptOAuthTokens: true,
    // Links the first Pocket ID sign-in to the board's existing user (created by the earlier
    // GitHub sign-in) when the emails match. Safe because the hook below refuses every account,
    // linked or new, except the approved subject.
    accountLinking: {
      enabled: true,
      trustedProviders: [OIDC_PROVIDER_ID],
      requireLocalEmailVerified: false,
    },
  },
  databaseHooks: {
    account: {
      create: {
        async before(account) {
          if (!isApprovedAccount(account.providerId, account.accountId, APPROVED_OIDC_SUB)) {
            throw new APIError("FORBIDDEN", {
              message: "This account is not approved for this board.",
            });
          }
          return { data: account };
        },
      },
    },
  },
});

export async function isApprovedUser(userId: string): Promise<boolean> {
  if (!APPROVED_OIDC_SUB) return false;
  const result = await pool.query(
    `SELECT 1 FROM account
     WHERE "userId" = $1 AND "providerId" = $2 AND "accountId" = $3`,
    [userId, OIDC_PROVIDER_ID, APPROVED_OIDC_SUB],
  );
  return result.rowCount === 1;
}

export type AuthSession = typeof auth.$Infer.Session;
