import { APPROVED_OIDC_SUB, OIDC_ISSUER } from "$app/env/private";
import { http, HttpResponse } from "msw";
import * as z from "zod";

const EMAIL = "owner@pile-of-memories.test";
const signInSchema = z.object({ url: z.url() }).loose();

/**
 * Pocket ID's discovery, token exchange and userinfo, always answering as the approved account.
 * The discovery document leaves out `jwks_uri`, so Better Auth reads the account from userinfo
 * instead of verifying a signed ID token; the real provider publishes its JWKS.
 */
export const pocketIdHandlers = [
  http.get(`${OIDC_ISSUER}/.well-known/openid-configuration`, () =>
    HttpResponse.json({
      issuer: OIDC_ISSUER,
      authorization_endpoint: `${OIDC_ISSUER}/authorize`,
      token_endpoint: `${OIDC_ISSUER}/api/oidc/token`,
      userinfo_endpoint: `${OIDC_ISSUER}/api/oidc/userinfo`,
      authorization_response_iss_parameter_supported: true,
      code_challenge_methods_supported: ["S256"],
    }),
  ),
  http.post(`${OIDC_ISSUER}/api/oidc/token`, () =>
    HttpResponse.json({
      access_token: "mock-pocket-id-token",
      token_type: "Bearer",
      expires_in: 600,
      scope: "openid profile email",
    }),
  ),
  http.get(`${OIDC_ISSUER}/api/oidc/userinfo`, () =>
    HttpResponse.json({
      sub: APPROVED_OIDC_SUB,
      preferred_username: "mock-owner",
      name: "Mock Owner",
      email: EMAIL,
      email_verified: true,
    }),
  ),
];

/**
 * Stands in for Pocket ID's passkey page, the one step that happens in the browser and so never
 * reaches MSW. Better Auth answers a sign-in with the authorize URL; this sends the browser
 * straight to the app's own callback, as Pocket ID would after the owner signs in, including
 * the RFC 9207 `iss` parameter.
 */
export async function approveSignIn(response: Response): Promise<Response> {
  if (!response.ok) return response;
  const body = signInSchema.parse(await response.json());
  const authorize = new URL(body.url);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", "mock-code");
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  callback.searchParams.set("iss", OIDC_ISSUER);

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return Response.json({ ...body, url: callback.href }, { status: response.status, headers });
}
