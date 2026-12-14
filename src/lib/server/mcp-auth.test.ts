import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from "jose";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

vi.mock("$app/env/private", () => ({
  OIDC_ISSUER: "https://auth.example.test",
  MCP_OAUTH_ISSUER: undefined,
  MCP_RESOURCE_URI: undefined,
  MCP_OAUTH_ALLOWED_SUBS: undefined,
  MCP_DEV_BYPASS: "false",
}));

import {
  authenticateMcpRequest,
  getMcpAuthMode,
  MCP_READ_SCOPE,
  MCP_WRITE_SCOPE,
  protectedResourceMetadataResponse,
  type McpOAuthConfig,
} from "./mcp-auth";

const issuer = "https://auth.example.test";
const resourceUri = "https://memories.example.test/api/mcp";
const resourceMetadataUrl =
  "https://memories.example.test/.well-known/oauth-protected-resource/api/mcp";

const oauthConfig: McpOAuthConfig = {
  issuer,
  resourceUri,
  resourceMetadataUrl,
  allowedSubs: null,
};

let privateKey: CryptoKey;
let otherPrivateKey: CryptoKey;
let keySet: JWTVerifyGetKey;

beforeAll(async () => {
  const mainPair = await generateKeyPair("ES256");
  privateKey = mainPair.privateKey;
  const publicJwk = await exportJWK(mainPair.publicKey);
  publicJwk.kid = "key-1";
  publicJwk.alg = "ES256";
  keySet = createLocalJWKSet({ keys: [publicJwk] });

  const otherPair = await generateKeyPair("ES256");
  otherPrivateKey = otherPair.privateKey;
});

async function signToken(
  claims: Record<string, unknown> = {},
  options: {
    typ?: string;
    iss?: string;
    aud?: string | string[];
    exp?: string | number;
    key?: CryptoKey;
    kid?: string;
  } = {},
) {
  const jwt = new SignJWT({
    sub: "user-1",
    client_id: "openmausbot",
    scope: `${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}`,
    ...claims,
  })
    .setProtectedHeader({
      alg: "ES256",
      typ: options.typ ?? "at+jwt",
      kid: options.kid ?? "key-1",
    })
    .setIssuer(options.iss ?? issuer)
    .setAudience(options.aud ?? resourceUri);

  if (options.exp !== undefined) {
    jwt.setExpirationTime(options.exp);
  } else {
    jwt.setExpirationTime("10m");
  }

  return jwt.sign(options.key ?? privateKey);
}

describe("getMcpAuthMode", () => {
  it("enables oauth when OIDC_ISSUER and MCP_RESOURCE_URI are configured", () => {
    const mode = getMcpAuthMode({ OIDC_ISSUER: issuer, MCP_RESOURCE_URI: resourceUri }, false);
    expect(mode).toEqual({
      kind: "oauth",
      config: {
        issuer,
        resourceUri,
        resourceMetadataUrl,
        allowedSubs: null,
      },
    });
  });

  it("prefers MCP_OAUTH_ISSUER over OIDC_ISSUER and parses allowedSubs", () => {
    const customIssuer = "https://mcp-auth.example.test";
    const mode = getMcpAuthMode(
      {
        OIDC_ISSUER: issuer,
        MCP_OAUTH_ISSUER: customIssuer,
        MCP_RESOURCE_URI: resourceUri,
        MCP_OAUTH_ALLOWED_SUBS: " user-1 , client-indexer ",
      },
      false,
    );
    expect(mode).toEqual({
      kind: "oauth",
      config: {
        issuer: customIssuer,
        resourceUri,
        resourceMetadataUrl,
        allowedSubs: new Set(["user-1", "client-indexer"]),
      },
    });
  });

  it("uses dev bypass locally or with MCP_DEV_BYPASS=true when MCP_RESOURCE_URI is unset", () => {
    expect(getMcpAuthMode({}, true)).toEqual({ kind: "dev" });
    expect(getMcpAuthMode({ OIDC_ISSUER: issuer }, true)).toEqual({ kind: "dev" });
    expect(getMcpAuthMode({ MCP_DEV_BYPASS: "true" }, false)).toEqual({ kind: "dev" });
  });

  it("fails closed in production when unconfigured, or when only half-configured", () => {
    expect(getMcpAuthMode({}, false).kind).toBe("disabled");
    expect(getMcpAuthMode({ OIDC_ISSUER: issuer }, false).kind).toBe("disabled");
    expect(getMcpAuthMode({ MCP_RESOURCE_URI: resourceUri }, true).kind).toBe("disabled");
    expect(getMcpAuthMode({ MCP_OAUTH_ISSUER: issuer }, true).kind).toBe("disabled");
  });
});

describe("authenticateMcpRequest", () => {
  it("accepts a valid RFC 9068 access token and preserves scopes, clientId, and sub", async () => {
    const token = await signToken({
      sub: "user-42",
      client_id: "openmausbot",
      scope: `${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}`,
    });
    const request = new Request(resourceUri, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });

    const result = await authenticateMcpRequest(request, {
      mode: { kind: "oauth", config: oauthConfig },
      keys: keySet,
    });

    expect(result).not.toBeInstanceOf(Response);
    if (result instanceof Response) return;
    expect(result.clientId).toBe("openmausbot");
    expect(result.scopes).toEqual([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
    expect(result.resource?.href).toBe(resourceUri);
    expect(result.resourceMetadataUrl).toBe(resourceMetadataUrl);
    expect(result.extra).toEqual({ sub: "user-42" });
  });

  it("accepts array aud (Pocket ID with OIDC scopes) and client_credentials sub", async () => {
    const token = await signToken(
      {
        sub: "client-sync",
        azp: "sync-script",
        scp: [MCP_READ_SCOPE],
        client_id: undefined,
        scope: undefined,
      },
      { aud: [resourceUri, issuer], typ: "application/at+jwt" },
    );
    const request = new Request(resourceUri, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });

    const result = await authenticateMcpRequest(request, {
      mode: { kind: "oauth", config: oauthConfig },
      keys: keySet,
    });

    expect(result).not.toBeInstanceOf(Response);
    if (result instanceof Response) return;
    expect(result.clientId).toBe("sync-script");
    expect(result.scopes).toEqual([MCP_READ_SCOPE]);
    expect(result.extra).toEqual({ sub: "client-sync" });
  });

  it("returns 401 with WWW-Authenticate resource_metadata when missing bearer token (even with cookie)", async () => {
    const request = new Request(resourceUri, {
      method: "POST",
      headers: { Cookie: "better-auth.session_token=should-be-ignored" },
    });

    const result = await authenticateMcpRequest(request, {
      mode: { kind: "oauth", config: oauthConfig },
      keys: keySet,
    });

    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(result.status).toBe(401);
    const header = result.headers.get("www-authenticate") ?? "";
    expect(header).toContain(`resource_metadata="${resourceMetadataUrl}"`);
    expect(header).toContain(`scope="${MCP_READ_SCOPE}"`);
  });

  it("rejects ID tokens (typ: JWT), wrong aud, wrong iss, wrong signature, expired tokens, and disallowed subs", async () => {
    const cases = [
      await signToken({}, { typ: "JWT" }),
      await signToken({}, { aud: "https://todos.example.test/api/mcp" }),
      await signToken({}, { iss: "https://evil.example.test" }),
      await signToken({}, { key: otherPrivateKey }),
      await signToken({}, { exp: Math.floor(Date.now() / 1000) - 60 }),
      await signToken({ client_id: undefined, azp: undefined }),
    ];

    for (const token of cases) {
      const response = await authenticateMcpRequest(
        new Request(resourceUri, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
        { mode: { kind: "oauth", config: oauthConfig }, keys: keySet },
      );
      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(401);
    }

    const restrictedConfig: McpOAuthConfig = {
      ...oauthConfig,
      allowedSubs: new Set(["allowed-user"]),
    };
    const disallowedToken = await signToken({ sub: "other-user" });
    const denied = await authenticateMcpRequest(
      new Request(resourceUri, {
        method: "POST",
        headers: { Authorization: `Bearer ${disallowedToken}` },
      }),
      { mode: { kind: "oauth", config: restrictedConfig }, keys: keySet },
    );
    expect(denied).toBeInstanceOf(Response);
    expect((denied as Response).status).toBe(401);
  });

  it("returns 503 when MCP is disabled and full local scopes in dev mode", async () => {
    const disabled = await authenticateMcpRequest(new Request(resourceUri, { method: "POST" }), {
      mode: { kind: "disabled", reason: "not configured" },
    });
    expect(disabled).toBeInstanceOf(Response);
    expect((disabled as Response).status).toBe(503);

    const dev = await authenticateMcpRequest(new Request(resourceUri, { method: "POST" }), {
      mode: { kind: "dev" },
    });
    expect(dev).not.toBeInstanceOf(Response);
    if (dev instanceof Response) return;
    expect(dev.clientId).toBe("dev-local");
    expect(dev.scopes).toEqual([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
  });
});

describe("protectedResourceMetadataResponse", () => {
  it("serves RFC 9728 metadata with CORS and cache headers", async () => {
    const response = protectedResourceMetadataResponse(
      new Request(resourceMetadataUrl, { method: "GET" }),
      { kind: "oauth", config: oauthConfig },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await response.json()).toEqual({
      resource: resourceUri,
      resource_name: "Pile of Memories",
      authorization_servers: [issuer],
      scopes_supported: [MCP_READ_SCOPE, MCP_WRITE_SCOPE],
      bearer_methods_supported: ["header"],
    });
  });

  it("handles OPTIONS preflight, rejects POST with 405, and returns 503 when disabled", () => {
    expect(
      protectedResourceMetadataResponse(new Request(resourceMetadataUrl, { method: "OPTIONS" }), {
        kind: "oauth",
        config: oauthConfig,
      }).status,
    ).toBe(204);

    expect(
      protectedResourceMetadataResponse(new Request(resourceMetadataUrl, { method: "POST" }), {
        kind: "oauth",
        config: oauthConfig,
      }).status,
    ).toBe(405);

    expect(
      protectedResourceMetadataResponse(new Request(resourceMetadataUrl, { method: "GET" }), {
        kind: "disabled",
        reason: "missing env",
      }).status,
    ).toBe(503);
  });
});
